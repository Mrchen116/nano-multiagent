//! Minimal RFC 1928 / RFC 1929 async SOCKS5 client with remote DNS (`ATYP=0x03`).

use std::net::IpAddr;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// Maximum duration for establishing a SOCKS5 tunnel (TCP connect + auth + CONNECT reply).
pub const SOCKS5_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Socks5Error {
    AuthRequired(String),
    ConnectFailed(String),
}

impl std::fmt::Display for Socks5Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::AuthRequired(msg) | Self::ConnectFailed(msg) => f.write_str(msg),
        }
    }
}

/// Dial `target_host:target_port` through a SOCKS5 proxy, always resolving domain names remotely (`ATYP=0x03`).
pub async fn connect_socks5(
    proxy_host: &str,
    proxy_port: u16,
    target_host: &str,
    target_port: u16,
    credentials: Option<(&str, &str)>,
) -> Result<TcpStream, Socks5Error> {
    connect_socks5_with_timeout(
        proxy_host,
        proxy_port,
        target_host,
        target_port,
        credentials,
        SOCKS5_HANDSHAKE_TIMEOUT,
    )
    .await
}

pub async fn connect_socks5_with_timeout(
    proxy_host: &str,
    proxy_port: u16,
    target_host: &str,
    target_port: u16,
    credentials: Option<(&str, &str)>,
    timeout: Duration,
) -> Result<TcpStream, Socks5Error> {
    tokio::time::timeout(
        timeout,
        connect_socks5_inner(proxy_host, proxy_port, target_host, target_port, credentials),
    )
    .await
    .map_err(|_| Socks5Error::ConnectFailed("SOCKS5 handshake timed out".into()))?
}

async fn connect_socks5_inner(
    proxy_host: &str,
    proxy_port: u16,
    target_host: &str,
    target_port: u16,
    credentials: Option<(&str, &str)>,
) -> Result<TcpStream, Socks5Error> {
    let mut stream = TcpStream::connect((proxy_host, proxy_port))
        .await
        .map_err(|e| Socks5Error::ConnectFailed(format!("SOCKS5 proxy unreachable: {e}")))?;
    let _ = stream.set_nodelay(true);

    let has_creds = credentials
        .map(|(u, p)| !u.is_empty() || !p.is_empty())
        .unwrap_or(false);
    let greeting: Vec<u8> = if has_creds {
        vec![0x05, 0x02, 0x00, 0x02]
    } else {
        vec![0x05, 0x01, 0x00]
    };
    stream
        .write_all(&greeting)
        .await
        .map_err(|e| Socks5Error::ConnectFailed(format!("SOCKS5 greeting failed: {e}")))?;

    let mut method_reply = [0u8; 2];
    stream
        .read_exact(&mut method_reply)
        .await
        .map_err(|e| Socks5Error::ConnectFailed(format!("SOCKS5 method reply failed: {e}")))?;
    if method_reply[0] != 0x05 {
        return Err(Socks5Error::ConnectFailed(
            "SOCKS5 server returned unsupported version".into(),
        ));
    }
    match method_reply[1] {
        0x00 => {}
        0x02 => {
            let Some((user, pass)) = credentials else {
                return Err(Socks5Error::AuthRequired(
                    "SOCKS5 proxy requires username/password authentication".into(),
                ));
            };
            let u_bytes = user.as_bytes();
            let p_bytes = pass.as_bytes();
            if u_bytes.len() > 255 || p_bytes.len() > 255 {
                return Err(Socks5Error::AuthRequired(
                    "SOCKS5 username or password exceeds 255 bytes".into(),
                ));
            }
            let mut auth_req = Vec::with_capacity(3 + u_bytes.len() + p_bytes.len());
            auth_req.push(0x01);
            auth_req.push(u_bytes.len() as u8);
            auth_req.extend_from_slice(u_bytes);
            auth_req.push(p_bytes.len() as u8);
            auth_req.extend_from_slice(p_bytes);
            stream
                .write_all(&auth_req)
                .await
                .map_err(|e| Socks5Error::ConnectFailed(format!("SOCKS5 auth write failed: {e}")))?;
            let mut auth_reply = [0u8; 2];
            stream
                .read_exact(&mut auth_reply)
                .await
                .map_err(|e| Socks5Error::ConnectFailed(format!("SOCKS5 auth reply failed: {e}")))?;
            if auth_reply[1] != 0x00 {
                return Err(Socks5Error::AuthRequired(
                    "SOCKS5 proxy rejected username/password credentials".into(),
                ));
            }
        }
        0xFF => {
            return Err(Socks5Error::AuthRequired(
                "SOCKS5 proxy requires authentication".into(),
            ));
        }
        other => {
            return Err(Socks5Error::ConnectFailed(format!(
                "SOCKS5 server selected unsupported auth method 0x{other:02x}"
            )));
        }
    }

    let clean_target = target_host.trim_matches(['[', ']']);
    let mut connect_req = Vec::with_capacity(7 + clean_target.len());
    connect_req.extend_from_slice(&[0x05, 0x01, 0x00]);
    match clean_target.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => {
            connect_req.push(0x01);
            connect_req.extend_from_slice(&v4.octets());
        }
        Ok(IpAddr::V6(v6)) => {
            connect_req.push(0x04);
            connect_req.extend_from_slice(&v6.octets());
        }
        Err(_) => {
            let domain = clean_target.as_bytes();
            if domain.is_empty() || domain.len() > 255 {
                return Err(Socks5Error::ConnectFailed(
                    "SOCKS5 target hostname length invalid".into(),
                ));
            }
            // RFC 1928 ATYP=0x03 delegates DNS resolution to the SOCKS5 proxy (socks5h semantics).
            connect_req.push(0x03);
            connect_req.push(domain.len() as u8);
            connect_req.extend_from_slice(domain);
        }
    }
    connect_req.extend_from_slice(&target_port.to_be_bytes());
    stream
        .write_all(&connect_req)
        .await
        .map_err(|e| Socks5Error::ConnectFailed(format!("SOCKS5 CONNECT write failed: {e}")))?;

    let mut header = [0u8; 4];
    stream
        .read_exact(&mut header)
        .await
        .map_err(|e| Socks5Error::ConnectFailed(format!("SOCKS5 CONNECT reply failed: {e}")))?;
    if header[0] != 0x05 {
        return Err(Socks5Error::ConnectFailed(
            "SOCKS5 CONNECT reply had invalid version".into(),
        ));
    }
    if header[1] != 0x00 {
        return Err(Socks5Error::ConnectFailed(format!(
            "SOCKS5 CONNECT rejected with code 0x{:02x}",
            header[1]
        )));
    }
    let addr_len: usize = match header[3] {
        0x01 => 4,
        0x04 => 16,
        0x03 => {
            let mut len_buf = [0u8; 1];
            stream
                .read_exact(&mut len_buf)
                .await
                .map_err(|e| Socks5Error::ConnectFailed(format!("SOCKS5 reply domain len failed: {e}")))?;
            len_buf[0] as usize
        }
        other => {
            return Err(Socks5Error::ConnectFailed(format!(
                "SOCKS5 reply had unsupported ATYP 0x{other:02x}"
            )));
        }
    };
    let mut discard = vec![0u8; addr_len + 2];
    stream
        .read_exact(&mut discard)
        .await
        .map_err(|e| Socks5Error::ConnectFailed(format!("SOCKS5 reply tail failed: {e}")))?;

    Ok(stream)
}
