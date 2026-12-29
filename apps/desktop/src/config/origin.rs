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

/// Outcome of classifying a `crewden-desktop://auth/callback|link` external OAuth deep link.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeepLinkOAuthOutcome {
    NotOAuthUrl,
    Callback {
        origin: String,
        desktop_nonce: String,
        code: Option<String>,
        error: Option<String>,
        provider: Option<String>,
        return_to: Option<String>,
    },
    Link {
        origin: String,
        desktop_nonce: String,
        provider: String,
        linked: bool,
        error: Option<String>,
    },
    Invalid(String),
}

/// Validate a 16-128 character URL-safe Desktop OAuth nonce.
pub fn is_valid_desktop_oauth_nonce(raw: &str) -> bool {
    (16..=128).contains(&raw.len())
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Validate and normalize a safe same-origin relative path for OAuth `return_to`.
pub fn sanitize_oauth_return_to(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || !trimmed.starts_with('/')
        || trimmed.starts_with("//")
        || trimmed.contains('\\')
        || trimmed.chars().any(char::is_control)
        || trimmed.chars().count() > 512
    {
        return None;
    }
    // Reject `/scheme:...` style paths that could be misread by browsers.
    let after_slash = &trimmed[1..];
    if let Some(colon_idx) = after_slash.find(':') {
        let prefix = &after_slash[..colon_idx];
        if !prefix.is_empty()
            && prefix.as_bytes()[0].is_ascii_alphabetic()
            && prefix
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
        {
            return None;
        }
    }
    Some(trimmed.to_string())
}

fn is_valid_oauth_error_code(raw: &str) -> bool {
    (1..=128).contains(&raw.len())
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_valid_oauth_provider(raw: &str) -> bool {
    matches!(raw, "google" | "github")
}

/// Classify `crewden-desktop://auth/callback?...` and `crewden-desktop://auth/link?...` (case-insensitive for Windows protocol forwarding).
pub fn classify_deep_link_oauth(raw: &str) -> DeepLinkOAuthOutcome {
    let Ok(parsed) = Url::parse(raw.trim()) else {
        return DeepLinkOAuthOutcome::NotOAuthUrl;
    };
    if !parsed.scheme().eq_ignore_ascii_case("crewden-desktop") {
        return DeepLinkOAuthOutcome::NotOAuthUrl;
    }
    let host = parsed.host_str().unwrap_or("");
    if !host.eq_ignore_ascii_case("auth") {
        return DeepLinkOAuthOutcome::NotOAuthUrl;
    }
    let path_seg = parsed.path().trim_matches('/');
    let is_callback = path_seg.eq_ignore_ascii_case("callback");
    let is_link = path_seg.eq_ignore_ascii_case("link");
    if !is_callback && !is_link {
        return DeepLinkOAuthOutcome::Invalid("Unsupported OAuth deep-link path".to_string());
    }

    let mut raw_origin: Option<String> = None;
    let mut desktop_nonce: Option<String> = None;
    let mut code: Option<String> = None;
    let mut error: Option<String> = None;
    let mut provider: Option<String> = None;
    let mut return_to: Option<String> = None;
    let mut status: Option<String> = None;

    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "origin" => raw_origin = Some(v.into_owned()),
            "desktop_nonce" => desktop_nonce = Some(v.into_owned()),
            "code" => code = Some(v.into_owned()),
            "error" => error = Some(v.into_owned()),
            "provider" => provider = Some(v.into_owned()),
            "return_to" => return_to = Some(v.into_owned()),
            "status" => status = Some(v.into_owned()),
            _ => {}
        }
    }

    let Some(raw_origin) = raw_origin else {
        return DeepLinkOAuthOutcome::Invalid("Missing origin parameter".to_string());
    };
    let origin = match normalize_im_origin(&raw_origin) {
        Ok(norm) => norm,
        Err(reason) => return DeepLinkOAuthOutcome::Invalid(reason),
    };
    let Some(desktop_nonce) = desktop_nonce.filter(|n| is_valid_desktop_oauth_nonce(n)) else {
        return DeepLinkOAuthOutcome::Invalid("Missing or invalid desktop_nonce".to_string());
    };
    if let Some(ref p) = provider {
        if !is_valid_oauth_provider(p) {
            return DeepLinkOAuthOutcome::Invalid("Invalid OAuth provider".to_string());
        }
    }
    if let Some(ref e) = error {
        if !is_valid_oauth_error_code(e) {
            return DeepLinkOAuthOutcome::Invalid("Invalid OAuth error code".to_string());
        }
    }

    if is_callback {
        let valid_code = code.and_then(|c| {
            let trimmed = c.trim();
            if trimmed.is_empty()
                || trimmed.chars().count() > 256
                || trimmed.chars().any(|ch| ch.is_control() || ch.is_whitespace())
            {
                None
            } else {
                Some(trimmed.to_string())
            }
        });
        if valid_code.is_none() && error.is_none() {
            return DeepLinkOAuthOutcome::Invalid("Missing OAuth code or error".to_string());
        }
        let safe_return_to = return_to.as_deref().and_then(sanitize_oauth_return_to);
        return DeepLinkOAuthOutcome::Callback {
            origin,
            desktop_nonce,
            code: valid_code,
            error,
            provider,
            return_to: safe_return_to,
        };
    }

    let Some(provider) = provider else {
        return DeepLinkOAuthOutcome::Invalid("Missing OAuth link provider".to_string());
    };
    match status.as_deref() {
        Some("linked") => DeepLinkOAuthOutcome::Link {
            origin,
            desktop_nonce,
            provider,
            linked: true,
            error: None,
        },
        Some("error") => {
            let Some(err_code) = error else {
                return DeepLinkOAuthOutcome::Invalid("Missing OAuth link error code".to_string());
            };
            DeepLinkOAuthOutcome::Link {
                origin,
                desktop_nonce,
                provider,
                linked: false,
                error: Some(err_code),
            }
        }
        _ => DeepLinkOAuthOutcome::Invalid("Invalid OAuth link status".to_string()),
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

        // OAuth deep-link parsing (including Windows uppercase forwarding) must not pollute connect classification.
        let valid_nonce = "0123456789abcdef0123456789abcdef";
        let cb_upper = format!(
            "CREWDEN-DESKTOP://AUTH/CALLBACK?code=abc123&origin=https%3A%2F%2Fim.crewden.work&desktop_nonce={valid_nonce}"
        );
        assert_eq!(classify_deep_link_connect(&cb_upper), DeepLinkConnectOutcome::NotConnectUrl);
        assert_eq!(
            classify_deep_link_oauth(&cb_upper),
            DeepLinkOAuthOutcome::Callback {
                origin: "https://im.crewden.work".to_string(),
                desktop_nonce: valid_nonce.to_string(),
                code: Some("abc123".to_string()),
                error: None,
                provider: None,
                return_to: None,
            }
        );

        let link_upper = format!(
            "CREWDEN-DESKTOP://AUTH/LINK?provider=github&status=linked&origin=https%3A%2F%2Fim.crewden.work&desktop_nonce={valid_nonce}"
        );
        assert_eq!(classify_deep_link_connect(&link_upper), DeepLinkConnectOutcome::NotConnectUrl);
        assert_eq!(
            classify_deep_link_oauth(&link_upper),
            DeepLinkOAuthOutcome::Link {
                origin: "https://im.crewden.work".to_string(),
                desktop_nonce: valid_nonce.to_string(),
                provider: "github".to_string(),
                linked: true,
                error: None,
            }
        );

        // Public cleartext HTTP origin and missing/short desktop_nonce are rejected as Invalid.
        assert!(matches!(
            classify_deep_link_oauth(&format!(
                "crewden-desktop://auth/callback?code=abc&origin=http%3A%2F%2Fim.crewden.work&desktop_nonce={valid_nonce}"
            )),
            DeepLinkOAuthOutcome::Invalid(_)
        ));
        assert!(matches!(
            classify_deep_link_oauth(
                "crewden-desktop://auth/callback?code=abc&origin=https%3A%2F%2Fim.crewden.work&desktop_nonce=short"
            ),
            DeepLinkOAuthOutcome::Invalid(_)
        ));
    }
}
