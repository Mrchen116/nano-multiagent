use url::Url;

pub const OFFICIAL_IM_ORIGIN: &str = "https://im.nanoim.win";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImOriginSecurity {
    Https,
    LoopbackHttp,
    PrivateHttp,
    RejectedPublicHttp,
}

impl ImOriginSecurity {
    pub fn is_cleartext_http(self) -> bool {
        matches!(self, Self::LoopbackHttp | Self::PrivateHttp | Self::RejectedPublicHttp)
    }
}

/// Classify an IM server origin using strict IPv4/IPv6 literal parsing and reserved-domain rules.
///
/// Official and other public hosts always reject cleartext `http://`.
pub fn classify_im_origin(raw: &str) -> Result<(String, ImOriginSecurity), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("IM server URL cannot be empty".to_string());
    }
    // Reject non-standard leading-zero IPv4 octets before `Url::parse` normalizes them as octal.
    if let Some(after_scheme) = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"))
    {
        let authority = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
        let host_part = authority.split(':').next().unwrap_or("");
        if !host_part.is_empty()
            && host_part.split('.').count() == 4
            && host_part.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            && host_part
                .split('.')
                .any(|seg| seg.len() > 1 && seg.starts_with('0'))
        {
            return Err("IPv4 octets must not use leading zeros".to_string());
        }
    }
    let parsed = Url::parse(trimmed).map_err(|_| "Invalid IM server URL".to_string())?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Only http:// and https:// IM server URLs are supported".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("IM server URL must not embed credentials".to_string());
    }
    if parsed.query().is_some()
        || parsed.fragment().is_some()
        || (parsed.path() != "/" && !parsed.path().is_empty())
    {
        return Err("IM server URL must not include a subpath, query, or fragment".to_string());
    }
    let host_str = parsed
        .host_str()
        .ok_or_else(|| "IM server URL must include a host".to_string())?;
    let lower_host = host_str.to_ascii_lowercase();
    let mut origin = format!("{}://{}", parsed.scheme(), lower_host);
    if let Some(port) = parsed.port() {
        origin.push_str(&format!(":{}", port));
    }

    if parsed.scheme() == "https" {
        return Ok((origin, ImOriginSecurity::Https));
    }
    if lower_host == "crewden.work" || lower_host.ends_with(".crewden.work") {
        return Ok((origin, ImOriginSecurity::RejectedPublicHttp));
    }

    match parsed.host() {
        Some(url::Host::Ipv4(ipv4)) => {
            if ipv4.is_loopback() {
                Ok((origin, ImOriginSecurity::LoopbackHttp))
            } else if ipv4.is_private() {
                Ok((origin, ImOriginSecurity::PrivateHttp))
            } else {
                Ok((origin, ImOriginSecurity::RejectedPublicHttp))
            }
        }
        Some(url::Host::Ipv6(ipv6)) => {
            if ipv6.is_loopback() {
                Ok((origin, ImOriginSecurity::LoopbackHttp))
            } else {
                let seg0 = ipv6.segments()[0];
                if (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80 {
                    Ok((origin, ImOriginSecurity::PrivateHttp))
                } else {
                    Ok((origin, ImOriginSecurity::RejectedPublicHttp))
                }
            }
        }
        Some(url::Host::Domain(domain)) => {
            let d = domain.to_ascii_lowercase();
            if d == "localhost" {
                Ok((origin, ImOriginSecurity::LoopbackHttp))
            } else if d.ends_with(".local") && d.len() > ".local".len() && !d.starts_with('.') {
                Ok((origin, ImOriginSecurity::PrivateHttp))
            } else {
                Ok((origin, ImOriginSecurity::RejectedPublicHttp))
            }
        }
        None => Err("IM server URL must include a host".to_string()),
    }
}

/// Normalize and validate an IM server origin (`https://...`, loopback `http://...`, or RFC1918/RFC4193/`.local` private `http://...`).
pub fn normalize_im_origin(raw: &str) -> Result<String, String> {
    let (origin, security) = classify_im_origin(raw)?;
    if security == ImOriginSecurity::RejectedPublicHttp {
        return Err(
            "官方与公网 IM 服务必须使用 https:// 加密连接（仅本机回环或局域网私有地址允许 http://）"
                .to_string(),
        );
    }
    Ok(origin)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeepLinkConnectOutcome {
    NotConnectUrl,
    Valid {
        origin: String,
        is_cleartext_http: bool,
        pairing_code: Option<String>,
        pairing_kind: Option<String>,
    },
    RejectedPublicHttp {
        attempted_origin: String,
    },
    Invalid(String),
}

/// Classify `crewden-desktop://connect?origin=<encoded>` or `crewden-desktop://pair(-node)?im=<encoded>&code=<code>` without mutating saved configuration.
pub fn classify_deep_link_connect(raw: &str) -> DeepLinkConnectOutcome {
    let Ok(parsed) = Url::parse(raw.trim()) else {
        return DeepLinkConnectOutcome::Invalid("Malformed crewden-desktop:// URL".to_string());
    };
    if parsed.scheme() != "crewden-desktop" {
        return DeepLinkConnectOutcome::NotConnectUrl;
    }
    let host_action = parsed.host_str().unwrap_or("");
    let path_action = parsed.path().trim_matches('/');
    let action = if !host_action.is_empty() {
        host_action
    } else {
        path_action
    };

    if action == "connect" {
        for (k, v) in parsed.query_pairs() {
            if k == "origin" {
                return match classify_im_origin(&v) {
                    Ok((origin, ImOriginSecurity::RejectedPublicHttp)) => {
                        DeepLinkConnectOutcome::RejectedPublicHttp {
                            attempted_origin: origin,
                        }
                    }
                    Ok((origin, security)) => DeepLinkConnectOutcome::Valid {
                        origin,
                        is_cleartext_http: security.is_cleartext_http(),
                        pairing_code: None,
                        pairing_kind: None,
                    },
                    Err(reason) => DeepLinkConnectOutcome::Invalid(reason),
                };
            }
        }
        return DeepLinkConnectOutcome::Invalid("Missing origin parameter".to_string());
    }

    if action == "pair-node" || action == "pair" {
        let mut im_param: Option<String> = None;
        let mut code_param: Option<String> = None;
        let mut kind_param: Option<String> = None;
        for (k, v) in parsed.query_pairs() {
            match k.as_ref() {
                "im" => im_param = Some(v.into_owned()),
                "origin" if im_param.is_none() => im_param = Some(v.into_owned()),
                "code" => code_param = Some(v.into_owned()),
                "kind" => kind_param = Some(v.into_owned()),
                _ => {}
            }
        }
        let Some(raw_im) = im_param else {
            return DeepLinkConnectOutcome::Invalid("Missing im parameter".to_string());
        };
        let (origin, security) = match classify_im_origin(&raw_im) {
            Ok((origin, ImOriginSecurity::RejectedPublicHttp)) => {
                return DeepLinkConnectOutcome::RejectedPublicHttp {
                    attempted_origin: origin,
                };
            }
            Ok(pair) => pair,
            Err(reason) => return DeepLinkConnectOutcome::Invalid(reason),
        };
        let Some(raw_code) = code_param else {
            return DeepLinkConnectOutcome::Invalid("Missing code parameter".to_string());
        };
        let trimmed_code = raw_code.trim();
        let code_chars = trimmed_code.chars().count();
        if !(4..=128).contains(&code_chars) || trimmed_code.chars().any(char::is_control) {
            return DeepLinkConnectOutcome::Invalid("Invalid pairing code parameter".to_string());
        }
        let resolved_kind = if action == "pair-node" {
            "node".to_string()
        } else if let Some(ref k) = kind_param {
            match k.trim() {
                "node" => "node".to_string(),
                "client" | "" => "client".to_string(),
                _ => {
                    return DeepLinkConnectOutcome::Invalid(
                        "Invalid pairing kind parameter".to_string(),
                    );
                }
            }
        } else {
            "client".to_string()
        };
        return DeepLinkConnectOutcome::Valid {
            origin,
            is_cleartext_http: security.is_cleartext_http(),
            pairing_code: Some(trimmed_code.to_string()),
            pairing_kind: Some(resolved_kind),
        };
    }

    DeepLinkConnectOutcome::NotConnectUrl
}

/// Parse `crewden-desktop://connect?origin=<encoded>` safely, rejecting public cleartext HTTP or bad schemes.
pub fn parse_deep_link_origin(raw: &str) -> Result<Option<String>, String> {
    match classify_deep_link_connect(raw) {
        DeepLinkConnectOutcome::NotConnectUrl => Ok(None),
        DeepLinkConnectOutcome::Valid { origin, .. } => Ok(Some(origin)),
        DeepLinkConnectOutcome::RejectedPublicHttp { attempted_origin } => Err(format!(
            "Deep-link origin {} must use https://",
            attempted_origin
        )),
        DeepLinkConnectOutcome::Invalid(reason) => Err(reason),
    }
}

/// Extract the account/service scope and app-relative destination of a native notification.
pub(crate) fn parse_notification_link(raw: &str) -> Result<Option<(String, String)>, String> {
    let parsed = Url::parse(raw.trim()).map_err(|_| "Malformed crewden-desktop:// URL".to_string())?;
    if parsed.scheme() != "crewden-desktop" {
        return Ok(None);
    }
    let action = parsed.host_str().unwrap_or("");
    if action != "open" && parsed.path().trim_matches('/') != "open" {
        return Ok(None);
    }
    let mut scope = None;
    let mut route = None;
    for (key, value) in parsed.query_pairs() {
        match key.as_ref() {
            "notification_scope" => scope = Some(value.into_owned()),
            "route" => {
                let path = value.trim();
                if !path.starts_with('/') || path.starts_with("//") || path.contains('\\') || path.chars().any(char::is_control) {
                    return Err("Deep-link route must be a safe app-relative path".to_string());
                }
                route = Some(path.to_owned());
            }
            _ => {}
        }
    }
    // Legacy Windows toasts carried a bare route. Its original account cannot be recovered.
    Ok(scope.zip(route))
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::DesktopCliOptions;

    #[test]
    fn parses_deep_link_and_enforces_strict_origin_security() {
        let ok = parse_deep_link_origin(
            "crewden-desktop://connect?origin=https%3A%2F%2Fim.crewden.work%2F",
        )
        .unwrap();
        assert_eq!(ok.as_deref(), Some("https://im.crewden.work"));

        let loopback = parse_deep_link_origin(
            "crewden-desktop://connect?origin=http%3A%2F%2F127.0.0.1%3A18080",
        )
        .unwrap();
        assert_eq!(loopback.as_deref(), Some("http://127.0.0.1:18080"));

        // Private RFC1918 LAN HTTP is allowed as cleartext HTTP with confirmation.
        assert_eq!(
            classify_deep_link_connect(
                "crewden-desktop://connect?origin=http%3A%2F%2F10.24.8.15%3A8011"
            ),
            DeepLinkConnectOutcome::Valid {
                origin: "http://10.24.8.15:8011".to_string(),
                is_cleartext_http: true,
                pairing_code: None,
                pairing_kind: None,
            }
        );

        // `crewden-desktop://pair-node` and `crewden-desktop://pair` parse origin + pairing metadata and reject public cleartext HTTP.
        assert_eq!(
            classify_deep_link_connect(
                "crewden-desktop://pair-node?im=https%3A%2F%2Fmacbook.tail1234.ts.net&code=CRWD-1234-5678-9ABC"
            ),
            DeepLinkConnectOutcome::Valid {
                origin: "https://macbook.tail1234.ts.net".to_string(),
                is_cleartext_http: false,
                pairing_code: Some("CRWD-1234-5678-9ABC".to_string()),
                pairing_kind: Some("node".to_string()),
            }
        );
        assert_eq!(
            classify_deep_link_connect(
                "crewden-desktop://pair?im=http%3A%2F%2F192.168.1.25%3A18011&code=CRWD-AAAA-BBBB-CCCC"
            ),
            DeepLinkConnectOutcome::Valid {
                origin: "http://192.168.1.25:18011".to_string(),
                is_cleartext_http: true,
                pairing_code: Some("CRWD-AAAA-BBBB-CCCC".to_string()),
                pairing_kind: Some("client".to_string()),
            }
        );
        assert!(matches!(
            classify_deep_link_connect(
                "crewden-desktop://pair-node?im=http%3A%2F%2Fevil.example&code=CRWD-1234-5678-9ABC"
            ),
            DeepLinkConnectOutcome::RejectedPublicHttp { .. }
        ));
        assert!(matches!(
            classify_deep_link_connect(
                "crewden-desktop://pair-node?im=https%3A%2F%2Fmacbook.tail1234.ts.net"
            ),
            DeepLinkConnectOutcome::Invalid(_)
        ));

        // Public domains, official *.crewden.work, 10.evil.com, and CGNAT 100.64.x MUST reject cleartext HTTP!
        for bad in [
            "http://im.crewden.work",
            "http://sub.crewden.work:8080",
            "http://10.evil.com",
            "http://192.168.evil.com",
            "http://100.64.0.1:8011",
            "http://evil.example",
        ] {
            assert!(
                normalize_im_origin(bad).is_err(),
                "Expected {} to be rejected",
                bad
            );
            let dl = format!(
                "crewden-desktop://connect?origin={}",
                url::form_urlencoded::byte_serialize(bad.as_bytes()).collect::<String>()
            );
            assert!(matches!(
                classify_deep_link_connect(&dl),
                DeepLinkConnectOutcome::RejectedPublicHttp { .. }
            ));
        }

        // CLI parse_from must preserve deep_link_url without overwriting opts.im_origin or crashing on rejected HTTP!
        let cli = DesktopCliOptions::parse_from([
            "crewden-desktop",
            "crewden-desktop://connect?origin=http%3A%2F%2Fim.crewden.work",
        ])
        .unwrap();
        assert!(cli.im_origin.is_none());
        assert_eq!(
            cli.deep_link_url.as_deref(),
            Some("crewden-desktop://connect?origin=http%3A%2F%2Fim.crewden.work")
        );

        assert!(parse_deep_link_origin(
            "crewden-desktop://connect?origin=https%3A%2F%2Fuser%3Apass%40im.example"
        )
        .is_err());

        let target = parse_notification_link(
            "crewden-desktop://open?notification_scope=test&route=%2Fsettings%2Fagents%2Feng-1%3Fview%3Dwork",
        )
        .unwrap();
        assert_eq!(target, Some(("test".to_owned(), "/settings/agents/eng-1?view=work".to_owned())));
        assert_eq!(parse_notification_link("crewden-desktop://open?route=%2Fchat%2Fold").unwrap(), None);
        assert!(parse_notification_link("crewden-desktop://open?route=%2F%2Fevil.example").is_err());
        assert!(parse_notification_link("crewden-desktop://open?route=https%3A%2F%2Fevil.example").is_err());

        // Case-insensitive Windows shell deep-link scheme and unattended CLI flag detection.
        let upper_cli = DesktopCliOptions::parse_from([
            "crewden-desktop",
            "CREWDEN-DESKTOP://connect?origin=https%3A%2F%2Fim.crewden.work",
        ])
        .unwrap();
        assert_eq!(
            upper_cli.deep_link_url.as_deref(),
            Some("CREWDEN-DESKTOP://connect?origin=https%3A%2F%2Fim.crewden.work")
        );
        assert_eq!(
            parse_deep_link_origin(upper_cli.deep_link_url.as_deref().unwrap())
                .unwrap()
                .as_deref(),
            Some("https://im.crewden.work")
        );
        assert!(!upper_cli.is_unattended());
        assert!(DesktopCliOptions::parse_from(["crewden-desktop", "--stop"]).unwrap().is_unattended());
        assert!(DesktopCliOptions::parse_from(["crewden-desktop", "--headless-host"]).unwrap().is_unattended());
        assert!(DesktopCliOptions::parse_from(["crewden-desktop", "--prepare-seed"]).unwrap().is_unattended());
        assert!(DesktopCliOptions::has_unattended_flag(&["crewden-desktop", "--stop", "--im-origin"]));
        assert!(!DesktopCliOptions::has_unattended_flag(&["crewden-desktop", "--background"]));
    }
}
