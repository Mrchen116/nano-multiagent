//! Bounded WebSocket tunneling through `LocalProxyBroker` with scheme-aware (`ws://` vs `wss://`) routing.

use crate::network_proxy::parse::is_loopback_host;
use crate::network_proxy::ProxyManager;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::{timeout_at, Instant};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::Request as WsRequest;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

/// Total connect + proxy tunnel + TLS/WebSocket upgrade handshake budget.
pub const WS_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

/// Internal broker-only header conveying whether a local `CONNECT` tunnel targets plaintext
/// (`http`/`ws`) or TLS (`https`/`wss`) so split OS proxy rules route `ws://` via `http_url`.
/// Stripped by `LocalProxyBroker` and never forwarded upstream.
pub(crate) const BROKER_TARGET_SCHEME_HEADER: &str = "X-Crewden-Target-Scheme";

#[derive(Debug, Clone)]
pub enum WsConnectError {
    /// Upstream explicitly rejected the WebSocket upgrade with an HTTP status (e.g., 429 or 503).
    HttpRejected {
        status: u16,
        retry_after: Option<u64>,
        detail: String,
    },
    /// Transport, DNS, TLS, proxy tunnel, timeout, or protocol failure.
    Transport(String),
}

impl std::fmt::Display for WsConnectError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::HttpRejected { detail, .. } | Self::Transport(detail) => f.write_str(detail),
        }
    }
}

fn map_tungstenite_connect_error(
    prefix: &str,
    err: tokio_tungstenite::tungstenite::Error,
) -> WsConnectError {
    if let tokio_tungstenite::tungstenite::Error::Http(resp) = err {
        let status = resp.status().as_u16();
        let retry_after = resp
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok()?.trim().parse::<u64>().ok())
            .filter(|s| *s > 0);
        return WsConnectError::HttpRejected {
            status,
            retry_after,
            detail: format!("Upstream rejected WebSocket upgrade with HTTP {status}"),
        };
    }
    WsConnectError::Transport(format!("{prefix}: {err}"))
}

#[allow(dead_code)]
pub fn ws_request_from_url(url: &str, origin: Option<&str>) -> Result<WsRequest<()>, String> {
    let mut req = url
        .into_client_request()
        .map_err(|e| format!("Invalid WebSocket URL: {e}"))?;
    if let Some(orig) = origin {
        if let Ok(hv) = tokio_tungstenite::tungstenite::http::HeaderValue::from_str(orig) {
            req.headers_mut().insert("Origin", hv);
        }
    }
    Ok(req)
}

impl ProxyManager {
    /// Establish a WebSocket connection through `LocalProxyBroker` (`CONNECT` + optional TLS)
    /// with a bounded total handshake timeout unless bypassed.
    pub async fn connect_ws(
        &self,
        req: WsRequest<()>,
        bypass_direct: bool,
    ) -> Result<WebSocketStream<MaybeTlsStream<TcpStream>>, WsConnectError> {
        self.connect_ws_with_timeout(req, bypass_direct, WS_CONNECT_TIMEOUT)
            .await
    }

    pub async fn connect_ws_with_timeout(
        &self,
        req: WsRequest<()>,
        bypass_direct: bool,
        timeout: Duration,
    ) -> Result<WebSocketStream<MaybeTlsStream<TcpStream>>, WsConnectError> {
        let deadline = Instant::now() + timeout;
        let uri = req.uri().clone();
        let scheme = uri.scheme_str().unwrap_or("wss");
        let host = uri
            .host()
            .ok_or_else(|| WsConnectError::Transport("WebSocket URL missing host".to_string()))?
            .trim_matches(['[', ']'])
            .to_string();
        let port = uri
            .port_u16()
            .unwrap_or(if scheme.eq_ignore_ascii_case("wss") {
                443
            } else {
                80
            });

        if bypass_direct || is_loopback_host(&host) {
            let (ws, _) = timeout_at(deadline, tokio_tungstenite::connect_async(req))
                .await
                .map_err(|_| WsConnectError::Transport("Direct WS connect timed out".to_string()))?
                .map_err(|e| map_tungstenite_connect_error("Direct WS connect failed", e))?;
            return Ok(ws);
        }

        let mut tcp = timeout_at(deadline, TcpStream::connect(("127.0.0.1", self.broker_port())))
            .await
            .map_err(|_| WsConnectError::Transport("Broker WS TCP connect timed out".to_string()))?
            .map_err(|e| WsConnectError::Transport(format!("Broker WS TCP connect failed: {e}")))?;
        let _ = tcp.set_nodelay(true);
        let target_auth = if host.contains(':') {
            format!("[{host}]:{port}")
        } else {
            format!("{host}:{port}")
        };
        let target_scheme = if scheme.eq_ignore_ascii_case("ws") || scheme.eq_ignore_ascii_case("http") {
            "http"
        } else {
            "https"
        };
        let connect_frame = format!(
            "CONNECT {target_auth} HTTP/1.1\r\nHost: {target_auth}\r\n{BROKER_TARGET_SCHEME_HEADER}: {target_scheme}\r\nProxy-Authorization: {}\r\n\r\n",
            self.expected_local_proxy_auth_header()
        );
        timeout_at(deadline, tcp.write_all(connect_frame.as_bytes()))
            .await
            .map_err(|_| WsConnectError::Transport("Broker WS CONNECT write timed out".to_string()))?
            .map_err(|e| WsConnectError::Transport(format!("Broker WS CONNECT write failed: {e}")))?;

        let mut buf = Vec::with_capacity(512);
        let mut chunk = [0u8; 512];
        loop {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                let status_line = std::str::from_utf8(&buf[..pos])
                    .unwrap_or("")
                    .lines()
                    .next()
                    .unwrap_or("");
                let status: u16 = status_line
                    .split_whitespace()
                    .nth(1)
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0);
                if !(200..=299).contains(&status) {
                    return Err(WsConnectError::Transport(format!(
                        "Broker WS CONNECT rejected with HTTP {status}"
                    )));
                }
                break;
            }
            if buf.len() > 8192 {
                return Err(WsConnectError::Transport(
                    "Broker WS CONNECT response too large".into(),
                ));
            }
            let n = timeout_at(deadline, tcp.read(&mut chunk))
                .await
                .map_err(|_| {
                    WsConnectError::Transport("Broker WS CONNECT read timed out".to_string())
                })?
                .map_err(|e| {
                    WsConnectError::Transport(format!("Broker WS CONNECT read failed: {e}"))
                })?;
            if n == 0 {
                return Err(WsConnectError::Transport(
                    "Broker closed connection during WS CONNECT".into(),
                ));
            }
            buf.extend_from_slice(&chunk[..n]);
        }

        let (ws, _) = timeout_at(
            deadline,
            tokio_tungstenite::client_async_tls_with_config(req, tcp, None, None),
        )
        .await
        .map_err(|_| {
            WsConnectError::Transport("WS handshake over broker tunnel timed out".to_string())
        })?
        .map_err(|e| map_tungstenite_connect_error("WS handshake over broker tunnel failed", e))?;
        Ok(ws)
    }
}
