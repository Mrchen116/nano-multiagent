//! Local dynamic HTTP/CONNECT proxy broker (`127.0.0.1:0`) with ephemeral Basic auth,
//! dynamic routing (Direct / HTTP / HTTPS-TLS / SOCKS5 remote DNS), and upstream 407 capture.

use crate::network_proxy::parse::{is_self_proxy, ProxyProtocol};
use crate::network_proxy::socks5::{connect_socks5, Socks5Error};
use crate::network_proxy::{AuthSource, ProxyManager, ResolvedRoute};
use base64::Engine as _;
use std::sync::{Arc, OnceLock};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::rustls::{ClientConfig, RootCertStore};
use tokio_rustls::TlsConnector;
use url::Url;

const MAX_HEADER_BYTES: usize = 64 * 1024;

trait AsyncStream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> AsyncStream for T {}

fn upstream_tls_connector() -> TlsConnector {
    static CONFIG: OnceLock<Arc<ClientConfig>> = OnceLock::new();
    let cfg = CONFIG.get_or_init(|| {
        let mut roots = RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let config = ClientConfig::builder_with_provider(Arc::new(
            tokio_rustls::rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .expect("rustls default protocol versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
        Arc::new(config)
    });
    TlsConnector::from(cfg.clone())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn basic_auth_header_value(username: &str, password: &str) -> String {
    let raw = format!("{username}:{password}");
    format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(raw.as_bytes())
    )
}

fn extract_realm(header_value: &str) -> Option<String> {
    let lower = header_value.to_ascii_lowercase();
    let idx = lower.find("realm=")?;
    let rest = header_value[idx + 6..].trim();
    if let Some(quoted) = rest.strip_prefix('"') {
        let end = quoted.find('"')?;
        let realm = quoted[..end].trim();
        return (!realm.is_empty()).then(|| realm.to_string());
    }
    let token = rest.split([',', ';', ' ']).next()?.trim();
    (!token.is_empty()).then(|| token.to_string())
}

/// Read HTTP header block up to `\r\n\r\n`, returning `(header_bytes_incl_crlfcrlf, leftover_body_bytes)`.
async fn read_http_head<S: AsyncRead + Unpin>(
    stream: &mut S,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 2048];
    loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head_end = pos + 4;
            let leftover = buf.split_off(head_end);
            return Ok((buf, leftover));
        }
        if buf.len() >= MAX_HEADER_BYTES {
            return Err("HTTP header block exceeded limit".into());
        }
        let n = stream
            .read(&mut chunk)
            .await
            .map_err(|e| format!("Read error: {e}"))?;
        if n == 0 {
            return Err("Unexpected EOF reading HTTP headers".into());
        }
        buf.extend_from_slice(&chunk[..n]);
    }
}

struct ParsedRequestHead {
    method: String,
    target: String,
    version: String,
    headers: Vec<(String, String)>,
}

fn parse_request_head(raw: &[u8]) -> Result<ParsedRequestHead, String> {
    let text = std::str::from_utf8(raw).map_err(|_| "Invalid UTF-8 in HTTP request headers")?;
    let mut lines = text.split("\r\n");
    let request_line = lines.next().ok_or("Missing HTTP request line")?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or("Missing HTTP method")?.to_string();
    let target = parts.next().ok_or("Missing HTTP target")?.to_string();
    let version = parts.next().unwrap_or("HTTP/1.1").to_string();

    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_string(), value.trim().to_string()));
        }
    }
    Ok(ParsedRequestHead {
        method,
        target,
        version,
        headers,
    })
}

fn parse_status_line(head: &[u8]) -> Option<(u16, Option<String>)> {
    let text = std::str::from_utf8(head).ok()?;
    let mut lines = text.split("\r\n");
    let first = lines.next()?;
    let status: u16 = first.split_whitespace().nth(1)?.parse().ok()?;
    let mut realm = None;
    if status == 407 {
        for line in lines {
            if let Some((name, val)) = line.split_once(':') {
                if name.trim().eq_ignore_ascii_case("proxy-authenticate") {
                    realm = extract_realm(val.trim());
                    break;
                }
            }
        }
    }
    Some((status, realm))
}

async fn write_simple_response<S: AsyncWrite + Unpin>(
    stream: &mut S,
    status: u16,
    reason: &str,
    extra_headers: &[(&str, &str)],
    body: &str,
) {
    let mut resp = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        resp.push_str(&format!("{k}: {v}\r\n"));
    }
    resp.push_str("\r\n");
    resp.push_str(body);
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

fn parse_authority_host_port(authority: &str, default_port: u16) -> Option<(String, u16)> {
    let trimmed = authority.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('[') {
        let close = rest.find(']')?;
        let host = &rest[..close];
        let tail = &rest[close + 1..];
        let port = if let Some(p) = tail.strip_prefix(':') {
            p.parse::<u16>().ok()?
        } else if tail.is_empty() {
            default_port
        } else {
            return None;
        };
        return Some((host.to_string(), port));
    }
    if let Some((h, p)) = trimmed.rsplit_once(':') {
        if !h.contains(':') {
            let port = p.parse::<u16>().ok()?;
            return Some((h.to_string(), port));
        }
    }
    Some((trimmed.to_string(), default_port))
}

async fn connect_upstream_http_proxy(
    protocol: ProxyProtocol,
    proxy_host: &str,
    proxy_port: u16,
) -> Result<Box<dyn AsyncStream>, String> {
    let tcp = TcpStream::connect((proxy_host, proxy_port))
        .await
        .map_err(|e| format!("Upstream proxy unreachable: {e}"))?;
    let _ = tcp.set_nodelay(true);
    match protocol {
        ProxyProtocol::Http => Ok(Box::new(tcp)),
        ProxyProtocol::Https => {
            let server_name = tokio_rustls::rustls::pki_types::ServerName::try_from(
                proxy_host.trim_matches(['[', ']']).to_string(),
            )
            .map_err(|_| "Invalid TLS server name for HTTPS proxy".to_string())?;
            let tls = upstream_tls_connector()
                .connect(server_name, tcp)
                .await
                .map_err(|e| format!("HTTPS proxy TLS handshake failed: {e}"))?;
            Ok(Box::new(tls))
        }
        ProxyProtocol::Socks5 => Err("Expected HTTP/HTTPS proxy protocol".into()),
    }
}

/// Bind `127.0.0.1:0` and spawn the async accept loop for `LocalProxyBroker`.
pub async fn start_broker(manager: Arc<ProxyManager>) -> Result<(u16, tokio::task::JoinHandle<()>), String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to bind local proxy broker: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read local proxy broker address: {e}"))?
        .port();

    let handle = tokio::spawn(async move {
        loop {
            let Ok((stream, _peer)) = listener.accept().await else {
                break;
            };
            let mgr = manager.clone();
            tokio::spawn(async move {
                handle_client_connection(stream, mgr).await;
            });
        }
    });
    Ok((port, handle))
}

async fn handle_client_connection(mut client: TcpStream, manager: Arc<ProxyManager>) {
    let _ = client.set_nodelay(true);
    let Ok((head_bytes, leftover)) = read_http_head(&mut client).await else {
        return;
    };
    let Ok(req) = parse_request_head(&head_bytes) else {
        write_simple_response(&mut client, 400, "Bad Request", &[], "Malformed HTTP proxy request").await;
        return;
    };

    // Constant-time ephemeral local token verification prevents local sibling processes
    // from piggybacking on saved corporate proxy credentials.
    let expected_auth = manager.expected_local_proxy_auth_header();
    let provided_auth = req
        .headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("proxy-authorization"))
        .map(|(_, v)| v.as_str());
    let authorized = provided_auth
        .map(|v| constant_time_eq(v.as_bytes(), expected_auth.as_bytes()))
        .unwrap_or(false);
    if !authorized {
        write_simple_response(
            &mut client,
            407,
            "Proxy Authentication Required",
            &[("Proxy-Authenticate", "Basic realm=\"Crewden Local Proxy\"")],
            "Local proxy authentication required",
        )
        .await;
        return;
    }

    if req.method.eq_ignore_ascii_case("CONNECT") {
        handle_connect(&mut client, &req, &leftover, &manager).await;
    } else {
        handle_plain_http(&mut client, &req, &leftover, &manager).await;
    }
}

async fn handle_connect(
    client: &mut TcpStream,
    req: &ParsedRequestHead,
    leftover: &[u8],
    manager: &Arc<ProxyManager>,
) {
    let Some((target_host, target_port)) = parse_authority_host_port(&req.target, 443) else {
        write_simple_response(client, 400, "Bad Request", &[], "Invalid CONNECT target").await;
        return;
    };
    if is_self_proxy(&target_host, target_port, manager.broker_port()) {
        write_simple_response(client, 403, "Forbidden", &[], "Refusing local proxy self-loop").await;
        return;
    }

    let route = manager.resolve_route("https", &target_host, target_port);
    let mut upstream: Box<dyn AsyncStream> = match route {
        ResolvedRoute::Direct => match TcpStream::connect((target_host.as_str(), target_port)).await {
            Ok(s) => {
                let _ = s.set_nodelay(true);
                Box::new(s)
            }
            Err(e) => {
                write_simple_response(
                    client,
                    502,
                    "Bad Gateway",
                    &[],
                    &format!("Direct connect failed: {e}"),
                )
                .await;
                return;
            }
        },
        ResolvedRoute::Upstream {
            source,
            protocol: ProxyProtocol::Socks5,
            origin,
            host,
            port,
            username,
            password,
        } => {
            let creds = username
                .as_deref()
                .zip(password.as_deref())
                .filter(|(u, p)| !u.is_empty() || !p.is_empty());
            match connect_socks5(&host, port, &target_host, target_port, creds).await {
                Ok(s) => {
                    manager.clear_auth_required_for_origin(&origin);
                    Box::new(s)
                }
                Err(Socks5Error::AuthRequired(msg)) => {
                    manager.record_auth_required(source, &origin, None);
                    write_simple_response(
                        client,
                        502,
                        "Bad Gateway",
                        &[],
                        &format!("Upstream SOCKS5 proxy {origin} requires authentication: {msg}"),
                    )
                    .await;
                    return;
                }
                Err(Socks5Error::ConnectFailed(msg)) => {
                    write_simple_response(
                        client,
                        502,
                        "Bad Gateway",
                        &[],
                        &format!("Upstream SOCKS5 proxy error: {msg}"),
                    )
                    .await;
                    return;
                }
            }
        }
        ResolvedRoute::Upstream {
            source,
            protocol,
            origin,
            host,
            port,
            username,
            password,
        } => {
            let mut proxy_stream = match connect_upstream_http_proxy(protocol, &host, port).await {
                Ok(s) => s,
                Err(err) => {
                    write_simple_response(client, 502, "Bad Gateway", &[], &err).await;
                    return;
                }
            };
            let target_authority = if target_host.contains(':') && !target_host.starts_with('[') {
                format!("[{target_host}]:{target_port}")
            } else {
                format!("{target_host}:{target_port}")
            };
            let mut connect_req = format!(
                "CONNECT {target_authority} HTTP/1.1\r\nHost: {target_authority}\r\nProxy-Connection: Keep-Alive\r\n"
            );
            if let Some((u, p)) = username
                .as_deref()
                .zip(password.as_deref())
                .filter(|(u, p)| !u.is_empty() || !p.is_empty())
            {
                connect_req.push_str(&format!(
                    "Proxy-Authorization: {}\r\n",
                    basic_auth_header_value(u, p)
                ));
            }
            connect_req.push_str("\r\n");
            if let Err(e) = proxy_stream.write_all(connect_req.as_bytes()).await {
                write_simple_response(
                    client,
                    502,
                    "Bad Gateway",
                    &[],
                    &format!("Upstream CONNECT write failed: {e}"),
                )
                .await;
                return;
            }
            let (resp_head, resp_leftover) = match read_http_head(&mut proxy_stream).await {
                Ok(v) => v,
                Err(err) => {
                    write_simple_response(
                        client,
                        502,
                        "Bad Gateway",
                        &[],
                        &format!("Upstream CONNECT read failed: {err}"),
                    )
                    .await;
                    return;
                }
            };
            match parse_status_line(&resp_head) {
                Some((200..=299, _)) => {
                    manager.clear_auth_required_for_origin(&origin);
                    if client
                        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                        .await
                        .is_err()
                    {
                        return;
                    }
                    if !leftover.is_empty() && proxy_stream.write_all(leftover).await.is_err() {
                        return;
                    }
                    if !resp_leftover.is_empty() && client.write_all(&resp_leftover).await.is_err() {
                        return;
                    }
                    let _ = tokio::io::copy_bidirectional(client, &mut proxy_stream).await;
                    return;
                }
                Some((407, realm)) => {
                    manager.record_auth_required(source, &origin, realm);
                    // Never forward raw 407 to local clients; they would blame the local broker token.
                    write_simple_response(
                        client,
                        502,
                        "Bad Gateway",
                        &[],
                        &format!("Upstream proxy {origin} requires authentication (407)"),
                    )
                    .await;
                    return;
                }
                Some((code, _)) => {
                    write_simple_response(
                        client,
                        502,
                        "Bad Gateway",
                        &[],
                        &format!("Upstream proxy rejected CONNECT with HTTP {code}"),
                    )
                    .await;
                    return;
                }
                None => {
                    write_simple_response(
                        client,
                        502,
                        "Bad Gateway",
                        &[],
                        "Upstream proxy returned malformed CONNECT response",
                    )
                    .await;
                    return;
                }
            }
        }
    };

    if client
        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        .await
        .is_err()
    {
        return;
    }
    if !leftover.is_empty() && upstream.write_all(leftover).await.is_err() {
        return;
    }
    let _ = tokio::io::copy_bidirectional(client, &mut upstream).await;
}

fn is_upgrade_request(req: &ParsedRequestHead) -> bool {
    req.headers
        .iter()
        .any(|(k, v)| k.eq_ignore_ascii_case("upgrade") && !v.trim().is_empty())
}

fn format_upgrade_connection_header(req: &ParsedRequestHead) -> String {
    let mut tokens: Vec<String> = Vec::new();
    let mut has_upgrade = false;
    for (k, v) in &req.headers {
        if !k.eq_ignore_ascii_case("connection") {
            continue;
        }
        for raw in v.split(',') {
            let token = raw.trim();
            if token.is_empty()
                || token.eq_ignore_ascii_case("close")
                || token.eq_ignore_ascii_case("proxy-authorization")
                || token.eq_ignore_ascii_case("proxy-connection")
            {
                continue;
            }
            if token.eq_ignore_ascii_case("upgrade") {
                has_upgrade = true;
            }
            if !tokens
                .iter()
                .any(|existing| existing.eq_ignore_ascii_case(token))
            {
                tokens.push(token.to_string());
            }
        }
    }
    if !has_upgrade {
        tokens.push("Upgrade".to_string());
    }
    tokens.join(", ")
}

fn format_origin_form_request(req: &ParsedRequestHead, url: &Url) -> Vec<u8> {
    let mut path_and_query = url.path().to_string();
    if path_and_query.is_empty() {
        path_and_query.push('/');
    }
    if let Some(q) = url.query() {
        path_and_query.push('?');
        path_and_query.push_str(q);
    }
    let upgrade = is_upgrade_request(req);
    let mut out = format!("{} {} {}\r\n", req.method, path_and_query, req.version);
    let mut has_host = false;
    for (k, v) in &req.headers {
        if k.eq_ignore_ascii_case("proxy-authorization")
            || k.eq_ignore_ascii_case("proxy-connection")
            || k.eq_ignore_ascii_case("connection")
        {
            continue;
        }
        if k.eq_ignore_ascii_case("host") {
            has_host = true;
        }
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    if !has_host {
        if let Some(h) = url.host_str() {
            if let Some(p) = url.port() {
                out.push_str(&format!("Host: {h}:{p}\r\n"));
            } else {
                out.push_str(&format!("Host: {h}\r\n"));
            }
        }
    }
    if upgrade {
        out.push_str(&format!(
            "Connection: {}\r\n\r\n",
            format_upgrade_connection_header(req)
        ));
    } else {
        out.push_str("Connection: close\r\n\r\n");
    }
    out.into_bytes()
}

fn format_upstream_http_proxy_request(
    req: &ParsedRequestHead,
    auth: Option<(&str, &str)>,
) -> Vec<u8> {
    let upgrade = is_upgrade_request(req);
    let mut out = format!("{} {} {}\r\n", req.method, req.target, req.version);
    for (k, v) in &req.headers {
        if k.eq_ignore_ascii_case("proxy-authorization")
            || k.eq_ignore_ascii_case("proxy-connection")
            || k.eq_ignore_ascii_case("connection")
        {
            continue;
        }
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    if let Some((u, p)) = auth {
        out.push_str(&format!(
            "Proxy-Authorization: {}\r\n",
            basic_auth_header_value(u, p)
        ));
    }
    if upgrade {
        out.push_str(&format!(
            "Proxy-Connection: keep-alive\r\nConnection: {}\r\n\r\n",
            format_upgrade_connection_header(req)
        ));
    } else {
        out.push_str("Proxy-Connection: close\r\nConnection: close\r\n\r\n");
    }
    out.into_bytes()
}

async fn write_simple_response_w<W: AsyncWrite + Unpin>(
    writer: &mut W,
    status: u16,
    reason: &str,
    extra_headers: &[(&str, &str)],
    body: &str,
) {
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    let _ = writer.write_all(head.as_bytes()).await;
    let _ = writer.write_all(body.as_bytes()).await;
    let _ = writer.flush().await;
}

async fn relay_http_response_checking_407<W: AsyncWrite + Unpin, R: AsyncRead + Unpin>(
    client_w: &mut W,
    upstream_r: &mut R,
    source: AuthSource,
    origin: &str,
    manager: &Arc<ProxyManager>,
) {
    let (resp_head, resp_leftover) = match read_http_head(upstream_r).await {
        Ok(v) => v,
        Err(err) => {
            write_simple_response_w(
                client_w,
                502,
                "Bad Gateway",
                &[],
                &format!("Upstream proxy response error: {err}"),
            )
            .await;
            return;
        }
    };
    if let Some((407, realm)) = parse_status_line(&resp_head) {
        manager.record_auth_required(source, origin, realm);
        write_simple_response_w(
            client_w,
            502,
            "Bad Gateway",
            &[],
            &format!("Upstream proxy {origin} requires authentication (407)"),
        )
        .await;
        return;
    }
    manager.clear_auth_required_for_origin(origin);
    if client_w.write_all(&resp_head).await.is_err() {
        return;
    }
    if !resp_leftover.is_empty() && client_w.write_all(&resp_leftover).await.is_err() {
        return;
    }
    let _ = tokio::io::copy(upstream_r, client_w).await;
    let _ = client_w.shutdown().await;
}

async fn handle_plain_http(
    client: &mut TcpStream,
    req: &ParsedRequestHead,
    leftover: &[u8],
    manager: &Arc<ProxyManager>,
) {
    let Ok(target_url) = Url::parse(&req.target) else {
        write_simple_response(
            client,
            400,
            "Bad Request",
            &[],
            "Plain HTTP proxy request must use absolute URL",
        )
        .await;
        return;
    };
    let Some(target_host_raw) = target_url.host_str() else {
        write_simple_response(client, 400, "Bad Request", &[], "Missing target host").await;
        return;
    };
    let target_host = target_host_raw.trim_matches(['[', ']']).to_string();
    let target_port = target_url.port_or_known_default().unwrap_or(80);
    if is_self_proxy(&target_host, target_port, manager.broker_port()) {
        write_simple_response(client, 403, "Forbidden", &[], "Refusing local proxy self-loop").await;
        return;
    }

    let route = manager.resolve_route(target_url.scheme(), &target_host, target_port);
    match route {
        ResolvedRoute::Direct => {
            let mut upstream = match TcpStream::connect((target_host.as_str(), target_port)).await {
                Ok(s) => s,
                Err(e) => {
                    write_simple_response(
                        client,
                        502,
                        "Bad Gateway",
                        &[],
                        &format!("Direct HTTP connect failed: {e}"),
                    )
                    .await;
                    return;
                }
            };
            let _ = upstream.set_nodelay(true);
            let head = format_origin_form_request(req, &target_url);
            if upstream.write_all(&head).await.is_err() {
                return;
            }
            if !leftover.is_empty() && upstream.write_all(leftover).await.is_err() {
                return;
            }
            let _ = tokio::io::copy_bidirectional(client, &mut upstream).await;
        }
        ResolvedRoute::Upstream {
            source,
            protocol: ProxyProtocol::Socks5,
            origin,
            host,
            port,
            username,
            password,
        } => {
            let creds = username
                .as_deref()
                .zip(password.as_deref())
                .filter(|(u, p)| !u.is_empty() || !p.is_empty());
            let mut upstream = match connect_socks5(&host, port, &target_host, target_port, creds).await {
                Ok(s) => {
                    manager.clear_auth_required_for_origin(&origin);
                    s
                }
                Err(Socks5Error::AuthRequired(msg)) => {
                    manager.record_auth_required(source, &origin, None);
                    write_simple_response(
                        client,
                        502,
                        "Bad Gateway",
                        &[],
                        &format!("Upstream SOCKS5 proxy {origin} requires authentication: {msg}"),
                    )
                    .await;
                    return;
                }
                Err(Socks5Error::ConnectFailed(msg)) => {
                    write_simple_response(
                        client,
                        502,
                        "Bad Gateway",
                        &[],
                        &format!("Upstream SOCKS5 proxy error: {msg}"),
                    )
                    .await;
                    return;
                }
            };
            let head = format_origin_form_request(req, &target_url);
            if upstream.write_all(&head).await.is_err() {
                return;
            }
            if !leftover.is_empty() && upstream.write_all(leftover).await.is_err() {
                return;
            }
            let _ = tokio::io::copy_bidirectional(client, &mut upstream).await;
        }
        ResolvedRoute::Upstream {
            source,
            protocol,
            origin,
            host,
            port,
            username,
            password,
        } => {
            let mut upstream = match connect_upstream_http_proxy(protocol, &host, port).await {
                Ok(s) => s,
                Err(err) => {
                    write_simple_response(client, 502, "Bad Gateway", &[], &err).await;
                    return;
                }
            };
            let creds = username
                .as_deref()
                .zip(password.as_deref())
                .filter(|(u, p)| !u.is_empty() || !p.is_empty());
            let head = format_upstream_http_proxy_request(req, creds);
            if is_upgrade_request(req) {
                if upstream.write_all(&head).await.is_err() {
                    return;
                }
                if !leftover.is_empty() && upstream.write_all(leftover).await.is_err() {
                    return;
                }
                if upstream.flush().await.is_err() {
                    return;
                }
                let (resp_head, resp_leftover) = match read_http_head(&mut upstream).await {
                    Ok(v) => v,
                    Err(err) => {
                        write_simple_response(
                            client,
                            502,
                            "Bad Gateway",
                            &[],
                            &format!("Upstream proxy response error: {err}"),
                        )
                        .await;
                        return;
                    }
                };
                match parse_status_line(&resp_head) {
                    Some((407, realm)) => {
                        manager.record_auth_required(source, &origin, realm);
                        write_simple_response(
                            client,
                            502,
                            "Bad Gateway",
                            &[],
                            &format!("Upstream proxy {origin} requires authentication (407)"),
                        )
                        .await;
                        return;
                    }
                    status => {
                        manager.clear_auth_required_for_origin(&origin);
                        if client.write_all(&resp_head).await.is_err() {
                            return;
                        }
                        if !resp_leftover.is_empty() && client.write_all(&resp_leftover).await.is_err() {
                            return;
                        }
                        if client.flush().await.is_err() {
                            return;
                        }
                        if matches!(status, Some((101, _))) {
                            let _ = tokio::io::copy_bidirectional(client, &mut upstream).await;
                        } else {
                            let _ = tokio::io::copy(&mut upstream, client).await;
                            let _ = client.shutdown().await;
                        }
                        return;
                    }
                }
            }
            let is_chunked = req.headers.iter().any(|(k, v)| {
                k.eq_ignore_ascii_case("transfer-encoding")
                    && v.to_ascii_lowercase().contains("chunked")
            });
            let content_len: usize = req
                .headers
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
                .and_then(|(_, v)| v.parse().ok())
                .unwrap_or(0);

            let (mut client_r, mut client_w) = client.split();
            let (mut up_r, mut up_w) = tokio::io::split(upstream);

            // Stream request head + body (Content-Length or Transfer-Encoding: chunked) concurrently
            // with reading upstream response headers so neither chunked uploads nor early 407s deadlock.
            let upload = async {
                if up_w.write_all(&head).await.is_err() {
                    return;
                }
                if !leftover.is_empty() && up_w.write_all(leftover).await.is_err() {
                    return;
                }
                if is_chunked {
                    let _ = tokio::io::copy(&mut client_r, &mut up_w).await;
                } else {
                    let remaining = content_len.saturating_sub(leftover.len());
                    if remaining > 0 {
                        let mut take = (&mut client_r).take(remaining as u64);
                        let _ = tokio::io::copy(&mut take, &mut up_w).await;
                    }
                }
                let _ = up_w.flush().await;
            };
            let download =
                relay_http_response_checking_407(&mut client_w, &mut up_r, source, &origin, manager);

            tokio::pin!(upload);
            tokio::pin!(download);
            tokio::select! {
                _ = &mut download => {}
                _ = &mut upload => {
                    download.await;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{DesktopCliOptions, DesktopPaths, PersistedHostConfig};
    use crate::network_proxy::os_proxy::SystemProxySnapshot;
    use crate::network_proxy::{ProxyMode, UpdateNetworkProxyBody};
    use std::fs;
    use std::time::Duration;
    use tempfile::TempDir;

    fn test_paths() -> (TempDir, DesktopPaths) {
        let dir = TempDir::new().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(dir.path().to_path_buf()),
            ..DesktopCliOptions::default()
        })
        .unwrap();
        fs::create_dir_all(&paths.desktop_home).unwrap();
        fs::create_dir_all(&paths.nano_install_root).unwrap();
        (dir, paths)
    }

    #[test]
    fn formats_upgrade_requests_preserving_connection_upgrade_and_closes_normal_http() {
        let ws_raw = concat!(
            "GET http://10.0.2.2:18021/im/ws/gateway?foo=1 HTTP/1.1\r\n",
            "Host: 10.0.2.2:18021\r\n",
            "Proxy-Authorization: Basic localtoken\r\n",
            "Proxy-Connection: keep-alive\r\n",
            "Upgrade: websocket\r\n",
            "Connection: keep-alive, Upgrade\r\n",
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n",
            "Sec-WebSocket-Version: 13\r\n\r\n"
        );
        let ws_req = parse_request_head(ws_raw.as_bytes()).unwrap();
        let url = Url::parse(&ws_req.target).unwrap();

        let origin = String::from_utf8(format_origin_form_request(&ws_req, &url)).unwrap();
        assert!(origin.starts_with("GET /im/ws/gateway?foo=1 HTTP/1.1\r\n"));
        assert!(origin.contains("Upgrade: websocket\r\n"));
        assert!(origin.contains("Connection: keep-alive, Upgrade\r\n"));
        assert!(!origin.contains("Connection: close"));
        assert!(!origin.contains("Proxy-Authorization"));

        let upstream =
            String::from_utf8(format_upstream_http_proxy_request(&ws_req, Some(("u", "p"))))
                .unwrap();
        assert!(upstream.starts_with("GET http://10.0.2.2:18021/im/ws/gateway?foo=1 HTTP/1.1\r\n"));
        assert!(upstream.contains("Upgrade: websocket\r\n"));
        assert!(upstream.contains("Proxy-Connection: keep-alive\r\n"));
        assert!(upstream.contains("Connection: keep-alive, Upgrade\r\n"));
        assert!(!upstream.contains("Connection: close"));
        assert!(!upstream.contains("Proxy-Connection: close"));
        assert!(upstream.contains("Proxy-Authorization: Basic "));

        // Upgrade header with omitted or close-only Connection still emits Connection: Upgrade.
        let minimal_ws = parse_request_head(
            b"GET http://10.0.2.2:18021/im/ws/gateway HTTP/1.1\r\nHost: 10.0.2.2:18021\r\nupgrade: websocket\r\nConnection: close\r\n\r\n",
        )
        .unwrap();
        let minimal_origin =
            String::from_utf8(format_origin_form_request(&minimal_ws, &url)).unwrap();
        assert!(minimal_origin.contains("Connection: Upgrade\r\n"));
        assert!(!minimal_origin.contains("Connection: close"));

        // Non-upgrade HTTP requests continue emitting Connection: close / Proxy-Connection: close.
        let plain = parse_request_head(
            b"GET http://10.0.2.2:18021/health HTTP/1.1\r\nHost: 10.0.2.2:18021\r\nConnection: keep-alive\r\n\r\n",
        )
        .unwrap();
        let plain_url = Url::parse(&plain.target).unwrap();
        let plain_origin =
            String::from_utf8(format_origin_form_request(&plain, &plain_url)).unwrap();
        assert!(plain_origin.ends_with("Connection: close\r\n\r\n"));
        let plain_upstream =
            String::from_utf8(format_upstream_http_proxy_request(&plain, None)).unwrap();
        assert!(plain_upstream.ends_with("Proxy-Connection: close\r\nConnection: close\r\n\r\n"));
    }

    #[tokio::test]
    async fn broker_preserves_ws_upgrade_and_streams_bidirectionally_over_direct_and_upstream_http() {
        let (_tmp, paths) = test_paths();
        let cfg = PersistedHostConfig::default();
        let mgr = ProxyManager::start(paths, &cfg, "gen-ws-upgrade".into(), false)
            .await
            .unwrap();
        let broker_port = mgr.broker_port();
        let local_auth = mgr.expected_local_proxy_auth_header();

        // 1. Direct route WebSocket upgrade test.
        mgr.update_config(UpdateNetworkProxyBody {
            expected_revision: None,
            mode: ProxyMode::Direct,
            manual: None,
            system_auth: None,
        })
        .unwrap();

        let ws_server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ws_port = ws_server.local_addr().unwrap().port();
        let direct_server_task = tokio::spawn(async move {
            let (mut sock, _) = ws_server.accept().await.unwrap();
            let (head, leftover) = read_http_head(&mut sock).await.unwrap();
            let head_text = String::from_utf8(head).unwrap();
            assert!(
                head_text.starts_with("GET /im/ws/gateway HTTP/1.1\r\n"),
                "unexpected request line: {head_text}"
            );
            assert!(
                head_text
                    .lines()
                    .any(|l| l.eq_ignore_ascii_case("upgrade: websocket")),
                "missing Upgrade header: {head_text}"
            );
            assert!(
                head_text
                    .lines()
                    .any(|l| l.eq_ignore_ascii_case("connection: upgrade")),
                "missing Connection: Upgrade header: {head_text}"
            );
            assert!(
                !head_text.to_ascii_lowercase().contains("connection: close"),
                "must not rewrite Upgrade to Connection: close: {head_text}"
            );

            sock.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n",
            )
            .await
            .unwrap();
            sock.flush().await.unwrap();

            let mut client_msg = leftover;
            while client_msg.len() < 11 {
                let mut buf = [0u8; 64];
                let n = sock.read(&mut buf).await.unwrap();
                assert!(n > 0, "unexpected EOF waiting for client frame");
                client_msg.extend_from_slice(&buf[..n]);
            }
            assert_eq!(&client_msg[..11], b"hello-ws-up");
            sock.write_all(b"pong-ws-down").await.unwrap();
            sock.flush().await.unwrap();
        });

        let mut direct_client = TcpStream::connect(("127.0.0.1", broker_port)).await.unwrap();
        let req = format!(
            "GET http://127.0.0.1:{ws_port}/im/ws/gateway HTTP/1.1\r\n\
             Host: 127.0.0.1:{ws_port}\r\n\
             Proxy-Authorization: {local_auth}\r\n\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\r\n"
        );
        direct_client.write_all(req.as_bytes()).await.unwrap();
        let (resp_head, mut resp_leftover) =
            tokio::time::timeout(Duration::from_secs(5), read_http_head(&mut direct_client))
                .await
                .unwrap()
                .unwrap();
        let resp_text = String::from_utf8(resp_head).unwrap();
        assert!(
            resp_text.starts_with("HTTP/1.1 101"),
            "expected 101 Switching Protocols, got: {resp_text}"
        );
        direct_client.write_all(b"hello-ws-up").await.unwrap();
        direct_client.flush().await.unwrap();
        while resp_leftover.len() < 12 {
            let mut buf = [0u8; 64];
            let n = tokio::time::timeout(Duration::from_secs(5), direct_client.read(&mut buf))
                .await
                .unwrap()
                .unwrap();
            assert!(n > 0, "unexpected EOF waiting for server frame");
            resp_leftover.extend_from_slice(&buf[..n]);
        }
        assert_eq!(&resp_leftover[..12], b"pong-ws-down");
        drop(direct_client);
        tokio::time::timeout(Duration::from_secs(5), direct_server_task)
            .await
            .unwrap()
            .unwrap();

        // 2. Upstream HTTP proxy route WebSocket upgrade test.
        let upstream_proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_port = upstream_proxy.local_addr().unwrap().port();
        let upstream_task = tokio::spawn(async move {
            let (mut sock, _) = upstream_proxy.accept().await.unwrap();
            let (head, leftover) = read_http_head(&mut sock).await.unwrap();
            let head_text = String::from_utf8(head).unwrap();
            assert!(
                head_text.starts_with("GET http://team.example.invalid:18021/im/ws/gateway HTTP/1.1\r\n"),
                "unexpected upstream proxy request line: {head_text}"
            );
            assert!(head_text
                .lines()
                .any(|l| l.eq_ignore_ascii_case("upgrade: websocket")));
            assert!(head_text
                .lines()
                .any(|l| l.eq_ignore_ascii_case("connection: upgrade")));
            assert!(head_text
                .lines()
                .any(|l| l.eq_ignore_ascii_case("proxy-connection: keep-alive")));
            assert!(!head_text.to_ascii_lowercase().contains("connection: close"));

            sock.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .await
            .unwrap();
            sock.flush().await.unwrap();

            let mut client_msg = leftover;
            while client_msg.len() < 10 {
                let mut buf = [0u8; 64];
                let n = sock.read(&mut buf).await.unwrap();
                assert!(n > 0, "unexpected EOF waiting for proxied client frame");
                client_msg.extend_from_slice(&buf[..n]);
            }
            assert_eq!(&client_msg[..10], b"upstream-c");
            sock.write_all(b"upstream-s").await.unwrap();
            sock.flush().await.unwrap();
        });

        mgr.update_config(UpdateNetworkProxyBody {
            expected_revision: None,
            mode: ProxyMode::System,
            manual: None,
            system_auth: None,
        })
        .unwrap();
        mgr.apply_system_proxy_snapshot(SystemProxySnapshot {
            enabled: true,
            http_url: Some(format!("http://127.0.0.1:{upstream_port}")),
            https_url: Some(format!("http://127.0.0.1:{upstream_port}")),
            socks_url: None,
            bypass_list: String::new(),
            pac_detected: false,
        });

        let mut proxied_client = TcpStream::connect(("127.0.0.1", broker_port)).await.unwrap();
        let proxied_req = format!(
            "GET http://team.example.invalid:18021/im/ws/gateway HTTP/1.1\r\n\
             Host: team.example.invalid:18021\r\n\
             Proxy-Authorization: {local_auth}\r\n\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\r\n"
        );
        proxied_client.write_all(proxied_req.as_bytes()).await.unwrap();
        let (p_head, mut p_leftover) =
            tokio::time::timeout(Duration::from_secs(5), read_http_head(&mut proxied_client))
                .await
                .unwrap()
                .unwrap();
        assert!(String::from_utf8(p_head).unwrap().starts_with("HTTP/1.1 101"));
        proxied_client.write_all(b"upstream-c").await.unwrap();
        proxied_client.flush().await.unwrap();
        while p_leftover.len() < 10 {
            let mut buf = [0u8; 64];
            let n = tokio::time::timeout(Duration::from_secs(5), proxied_client.read(&mut buf))
                .await
                .unwrap()
                .unwrap();
            assert!(n > 0, "unexpected EOF waiting for proxied server frame");
            p_leftover.extend_from_slice(&buf[..n]);
        }
        assert_eq!(&p_leftover[..10], b"upstream-s");
        drop(proxied_client);
        tokio::time::timeout(Duration::from_secs(5), upstream_task)
            .await
            .unwrap()
            .unwrap();

        mgr.shutdown_and_cleanup();
    }
}
