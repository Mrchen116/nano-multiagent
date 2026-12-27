//! Proxy URL parsing, credential redaction, and dynamic bypass matching (host/suffix/CIDR/<local>).

use std::net::{IpAddr, Ipv4Addr};
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProxyProtocol {
    Http,
    Https,
    Socks5,
}

impl ProxyProtocol {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Http => "http",
            Self::Https => "https",
            Self::Socks5 => "socks5",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SplitProxyUrl {
    pub protocol: ProxyProtocol,
    pub origin: String,
    pub host: String,
    pub port: u16,
    pub has_credentials: bool,
    pub username: Option<String>,
    pub password: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxyParseError {
    pub code: &'static str,
    pub message: String,
}

impl ProxyParseError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

fn contains_control_chars(value: &str) -> bool {
    value.bytes().any(|b| b == 0 || b == b'\r' || b == b'\n')
}

fn default_port(protocol: ProxyProtocol) -> u16 {
    match protocol {
        ProxyProtocol::Http => 80,
        ProxyProtocol::Https => 443,
        ProxyProtocol::Socks5 => 1080,
    }
}

fn percent_decode_once(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| raw.to_string())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Validate a credential-free `http://`, `https://`, or `socks5://` proxy origin.
pub fn validate_proxy_origin(raw: &str) -> Result<SplitProxyUrl, ProxyParseError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ProxyParseError::new(
            "invalid_proxy_url",
            "Proxy URL is required when manual proxy is enabled",
        ));
    }
    if contains_control_chars(trimmed) {
        return Err(ProxyParseError::new(
            "invalid_proxy_url",
            "Proxy URL must be a valid http://, https://, or socks5:// address",
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("socks") && !lower.starts_with("socks5://") {
        return Err(ProxyParseError::new(
            "invalid_proxy_scheme",
            "Only http://, https://, and socks5:// proxies are supported; socks:// is not supported",
        ));
    }
    let parsed = Url::parse(trimmed).map_err(|_| {
        ProxyParseError::new(
            "invalid_proxy_url",
            "Proxy URL must be a valid http://, https://, or socks5:// address",
        )
    })?;
    let protocol = match parsed.scheme() {
        "http" => ProxyProtocol::Http,
        "https" => ProxyProtocol::Https,
        "socks5" => ProxyProtocol::Socks5,
        _ => {
            return Err(ProxyParseError::new(
                "invalid_proxy_scheme",
                "Only http://, https://, and socks5:// proxies are supported; socks:// is not supported",
            ));
        }
    };
    let host_str = parsed.host_str().ok_or_else(|| {
        ProxyParseError::new("invalid_proxy_url", "Proxy URL must include a hostname")
    })?;
    if host_str.is_empty() {
        return Err(ProxyParseError::new(
            "invalid_proxy_url",
            "Proxy URL must include a hostname",
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(ProxyParseError::new(
            "invalid_proxy_credentials",
            "Proxy URL must not embed credentials when validated as an origin",
        ));
    }
    let clean_path = parsed.path().is_empty() || parsed.path() == "/";
    if !clean_path || parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(ProxyParseError::new(
            "invalid_proxy_url",
            "Proxy URL must only include scheme, host, and optional port",
        ));
    }
    let port = parsed.port().unwrap_or_else(|| default_port(protocol));
    let canonical_host = host_str.to_ascii_lowercase();
    let origin = if let Some(explicit_port) = parsed.port() {
        format!("{}://{}:{}", protocol.as_str(), canonical_host, explicit_port)
    } else {
        format!("{}://{}", protocol.as_str(), canonical_host)
    };
    Ok(SplitProxyUrl {
        protocol,
        origin,
        host: canonical_host.trim_matches(['[', ']']).to_string(),
        port,
        has_credentials: false,
        username: None,
        password: None,
    })
}

/// Split a clean or authenticated `http://`, `https://`, or `socks5://` proxy URL.
///
/// Handles unencoded special characters (`@`, `:`, `#`, `?`, `/`, `\`) inside passwords and
/// decodes percent-encoded userinfo once to match `packages/product-contracts/src/desktop-local.ts`.
pub fn split_proxy_url(raw: &str) -> Result<SplitProxyUrl, ProxyParseError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ProxyParseError::new(
            "invalid_proxy_url",
            "Proxy URL is required when manual proxy is enabled",
        ));
    }
    if contains_control_chars(trimmed) {
        return Err(ProxyParseError::new(
            "invalid_proxy_url",
            "Proxy URL must be a valid http://, https://, or socks5:// address",
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("socks") && !lower.starts_with("socks5://") {
        return Err(ProxyParseError::new(
            "invalid_proxy_scheme",
            "Only http://, https://, and socks5:// proxies are supported; socks:// is not supported",
        ));
    }
    let (scheme, rest) = if let Some(rest) = trimmed
        .get(..7)
        .filter(|p| p.eq_ignore_ascii_case("http://"))
        .map(|_| &trimmed[7..])
    {
        ("http", rest)
    } else if let Some(rest) = trimmed
        .get(..8)
        .filter(|p| p.eq_ignore_ascii_case("https://"))
        .map(|_| &trimmed[8..])
    {
        ("https", rest)
    } else if let Some(rest) = trimmed
        .get(..9)
        .filter(|p| p.eq_ignore_ascii_case("socks5://"))
        .map(|_| &trimmed[9..])
    {
        ("socks5", rest)
    } else {
        return Err(ProxyParseError::new(
            "invalid_proxy_url",
            "Proxy URL must be a valid http://, https://, or socks5:// address",
        ));
    };
    if rest.is_empty() {
        return Err(ProxyParseError::new(
            "invalid_proxy_url",
            "Proxy URL must include a hostname",
        ));
    }

    // Reject path/query/hash containing `@` before splitting on the last `@`.
    if let Ok(std_url) = Url::parse(trimmed) {
        let has_path = !std_url.path().is_empty() && std_url.path() != "/";
        if std_url.username().is_empty()
            && std_url.password().is_none()
            && (has_path || std_url.query().is_some() || std_url.fragment().is_some())
        {
            return Err(ProxyParseError::new(
                "invalid_proxy_url",
                "Proxy URL must only include scheme, host, and optional port",
            ));
        }
    }

    let Some(last_at) = rest.rfind('@') else {
        return validate_proxy_origin(&format!("{scheme}://{rest}"));
    };
    let userinfo = &rest[..last_at];
    let host_part = &rest[last_at + 1..];
    if userinfo.is_empty() || userinfo == ":" {
        return Err(ProxyParseError::new(
            "invalid_proxy_credentials",
            "Proxy credentials cannot be empty when @ is present in the proxy URL",
        ));
    }
    if host_part.is_empty() {
        return Err(ProxyParseError::new(
            "invalid_proxy_url",
            "Proxy URL must include a hostname",
        ));
    }
    let (raw_user, raw_pass) = match userinfo.find(':') {
        Some(idx) => (&userinfo[..idx], &userinfo[idx + 1..]),
        None => (userinfo, ""),
    };
    if raw_user.contains('/') || raw_user.contains('?') || raw_user.contains('#') {
        return Err(ProxyParseError::new(
            "invalid_proxy_url",
            "Proxy URL must only include scheme, host, and optional port",
        ));
    }
    let mut origin = validate_proxy_origin(&format!("{scheme}://{host_part}"))?;
    origin.has_credentials = true;
    origin.username = Some(percent_decode_once(raw_user));
    origin.password = Some(percent_decode_once(raw_pass));
    Ok(origin)
}

pub fn validate_credential_component(value: &str) -> Result<(), ProxyParseError> {
    if contains_control_chars(value) {
        return Err(ProxyParseError::new(
            "invalid_proxy_credentials",
            "Proxy credentials cannot contain control characters",
        ));
    }
    Ok(())
}

/// Redact password segments in `http://`, `https://`, `socks://`, and `socks5://` URLs.
pub fn redact_url_credentials(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    let bytes = text.as_bytes();
    while cursor < bytes.len() {
        let rem = &text[cursor..];
        let scheme_len = ["https://", "http://", "socks5://", "socks://"]
            .iter()
            .find_map(|prefix| {
                rem.get(..prefix.len())
                    .filter(|s| s.eq_ignore_ascii_case(prefix))
                    .map(|_| prefix.len())
            });
        let Some(slen) = scheme_len else {
            let ch = rem.chars().next().unwrap();
            out.push(ch);
            cursor += ch.len_utf8();
            continue;
        };
        let auth_start = cursor + slen;
        let mut auth_end = auth_start;
        while auth_end < bytes.len() {
            let b = bytes[auth_end];
            if b.is_ascii_whitespace() || matches!(b, b'/' | b'\'' | b'"' | b'`' | b'<' | b'>') {
                break;
            }
            auth_end += 1;
        }
        let authority = &text[auth_start..auth_end];
        if let Some(at_pos) = authority.rfind('@') {
            let userinfo = &authority[..at_pos];
            if let Some(colon_pos) = userinfo.find(':') {
                out.push_str(&text[cursor..auth_start]);
                out.push_str(&userinfo[..colon_pos + 1]);
                out.push_str("[redacted]");
                out.push_str(&authority[at_pos..]);
                cursor = auth_end;
                continue;
            }
        }
        out.push_str(&text[cursor..auth_end]);
        cursor = auth_end;
    }
    out
}

/// True when `host` resolves to this machine (localhost, `127.0.0.0/8`, `::1`, `0.0.0.0`, `::`).
pub fn is_loopback_host(hostname: &str) -> bool {
    let clean = hostname
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if clean == "localhost" || clean.ends_with(".localhost") {
        return true;
    }
    if let Ok(ip) = clean.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => v4.is_loopback() || v4.is_unspecified(),
            IpAddr::V6(v6) => {
                v6.is_loopback()
                    || v6.is_unspecified()
                    || v6
                        .to_ipv4_mapped()
                        .is_some_and(|v4| v4.is_loopback() || v4.is_unspecified())
            }
        };
    }
    false
}

/// True when a proxy target points back to this Desktop instance's own local broker port.
pub fn is_self_proxy(host: &str, port: u16, broker_port: u16) -> bool {
    port == broker_port && is_loopback_host(host)
}

/// Parse an IPv4 CIDR entry including macOS shorthand like `169.254/16` or `10/8`.
fn parse_ipv4_cidr(raw: &str) -> Option<(u32, u32)> {
    let (ip_part, prefix_str) = raw.split_once('/')?;
    let prefix: u32 = prefix_str.parse().ok()?;
    if prefix > 32 {
        return None;
    }
    let parts: Vec<&str> = ip_part.split('.').collect();
    if parts.is_empty() || parts.len() > 4 {
        return None;
    }
    let mut octets = [0u8; 4];
    for (idx, part) in parts.iter().enumerate() {
        octets[idx] = part.parse::<u8>().ok()?;
    }
    let base = u32::from(Ipv4Addr::from(octets));
    let mask = if prefix == 0 {
        0
    } else {
        !0u32 << (32 - prefix)
    };
    Some((base & mask, mask))
}

fn match_ipv4_wildcard(pattern: &str, target: Ipv4Addr) -> bool {
    if !pattern.contains('*') {
        return false;
    }
    let p_parts: Vec<&str> = pattern.split('.').collect();
    if p_parts.len() > 4 || p_parts.is_empty() {
        return false;
    }
    let octets = target.octets();
    for (idx, seg) in p_parts.iter().enumerate() {
        if *seg == "*" {
            if idx + 1 == p_parts.len() {
                return true;
            }
            continue;
        }
        let Ok(val) = seg.parse::<u8>() else {
            return false;
        };
        if octets[idx] != val {
            return false;
        }
    }
    p_parts.len() == 4
}

fn split_entry_host_port(entry: &str) -> (&str, Option<u16>) {
    if let Some(rest) = entry.strip_prefix('[') {
        if let Some(close) = rest.find(']') {
            let host = &rest[..close];
            let tail = &rest[close + 1..];
            if let Some(port_str) = tail.strip_prefix(':') {
                if let Ok(port) = port_str.parse::<u16>() {
                    return (host, Some(port));
                }
            }
            return (host, None);
        }
    }
    if let Some(colon) = entry.find(':') {
        if entry[colon + 1..].find(':').is_none() {
            if let Ok(port) = entry[colon + 1..].parse::<u16>() {
                return (&entry[..colon], Some(port));
            }
        }
    }
    (entry, None)
}

/// Evaluate whether `(target_host, target_port)` must bypass upstream proxy routing.
///
/// Always bypasses loopback and `extra_direct_hosts` (such as verified `lan://` IM hosts),
/// then evaluates comma/semicolon/whitespace-separated bypass lists supporting:
/// - `*` (bypass all)
/// - `<local>` (Windows unqualified hostnames with no dot)
/// - exact host / domain suffix / leading `.` or `*.` (with optional `:port`)
/// - IPv4 CIDR (including macOS shorthand like `169.254/16`) and wildcard IPv4 (`192.168.*`)
pub fn should_bypass_proxy(
    target_host: &str,
    target_port: u16,
    bypass_lists: &[&str],
    extra_direct_hosts: &[String],
) -> bool {
    let clean_host = target_host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if is_loopback_host(&clean_host) {
        return true;
    }
    for direct in extra_direct_hosts {
        let d = direct
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .trim_end_matches('.')
            .to_ascii_lowercase();
        if !d.is_empty() && clean_host == d {
            return true;
        }
    }
    let parsed_ip = clean_host.parse::<IpAddr>().ok();
    let parsed_v4 = match parsed_ip {
        Some(IpAddr::V4(v4)) => Some(v4),
        Some(IpAddr::V6(v6)) => v6.to_ipv4_mapped(),
        None => None,
    };

    for list in bypass_lists {
        for raw_entry in list.split(|c: char| c == ',' || c == ';' || c.is_ascii_whitespace()) {
            let entry = raw_entry.trim().to_ascii_lowercase();
            if entry.is_empty() {
                continue;
            }
            if entry == "*" {
                return true;
            }
            if entry == "<local>" {
                if parsed_ip.is_none() && !clean_host.contains('.') {
                    return true;
                }
                continue;
            }
            if let Some((net, mask)) = parse_ipv4_cidr(&entry) {
                if let Some(v4) = parsed_v4 {
                    if (u32::from(v4) & mask) == net {
                        return true;
                    }
                }
                continue;
            }
            let (entry_host_raw, entry_port) = split_entry_host_port(&entry);
            if let Some(p) = entry_port {
                if p != target_port {
                    continue;
                }
            }
            if let Some(v4) = parsed_v4 {
                if match_ipv4_wildcard(entry_host_raw, v4) {
                    return true;
                }
            }
            let candidate = entry_host_raw
                .trim_start_matches("*.")
                .trim_start_matches('.')
                .trim_end_matches('.');
            if candidate.is_empty() {
                continue;
            }
            if clean_host == candidate || clean_host.ends_with(&format!(".{candidate}")) {
                return true;
            }
        }
    }
    false
}
