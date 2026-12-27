use super::*;
use crate::config::{DesktopCliOptions, DesktopPaths, PersistedHostConfig};
use crate::network_proxy::os_proxy::SystemProxySnapshot;
use crate::network_proxy::socks5::connect_socks5_with_timeout;
use crate::network_proxy::{
    ws_request_from_url, ProxyMode, UpdateNetworkProxyBody, WsConnectError,
};
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};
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
        String::from_utf8(format_upstream_http_proxy_request(&ws_req, Some(("u", "p")))).unwrap();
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
    let minimal_origin = String::from_utf8(format_origin_form_request(&minimal_ws, &url)).unwrap();
    assert!(minimal_origin.contains("Connection: Upgrade\r\n"));
    assert!(!minimal_origin.contains("Connection: close"));

    // Non-upgrade HTTP requests continue emitting Connection: close / Proxy-Connection: close.
    let plain = parse_request_head(
        b"GET http://10.0.2.2:18021/health HTTP/1.1\r\nHost: 10.0.2.2:18021\r\nConnection: keep-alive\r\n\r\n",
    )
    .unwrap();
    let plain_url = Url::parse(&plain.target).unwrap();
    let plain_origin = String::from_utf8(format_origin_form_request(&plain, &plain_url)).unwrap();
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
        assert!(head_text.starts_with("GET /im/ws/gateway HTTP/1.1\r\n"));
        assert!(head_text
            .lines()
            .any(|l| l.eq_ignore_ascii_case("upgrade: websocket")));
        assert!(head_text
            .lines()
            .any(|l| l.eq_ignore_ascii_case("connection: upgrade")));
        assert!(!head_text.to_ascii_lowercase().contains("connection: close"));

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
            assert!(n > 0);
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
    assert!(String::from_utf8(resp_head).unwrap().starts_with("HTTP/1.1 101"));
    direct_client.write_all(b"hello-ws-up").await.unwrap();
    direct_client.flush().await.unwrap();
    while resp_leftover.len() < 12 {
        let mut buf = [0u8; 64];
        let n = tokio::time::timeout(Duration::from_secs(5), direct_client.read(&mut buf))
            .await
            .unwrap()
            .unwrap();
        assert!(n > 0);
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
            head_text.starts_with("GET http://team.example.invalid:18021/im/ws/gateway HTTP/1.1\r\n")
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
            assert!(n > 0);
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
        assert!(n > 0);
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

#[tokio::test]
async fn split_system_proxy_routes_plaintext_ws_via_http_proxy_and_wss_via_https_proxy() {
    let (_tmp, paths) = test_paths();
    let cfg = PersistedHostConfig::default();
    let mgr = ProxyManager::start(paths, &cfg, "gen-split-ws".into(), false)
        .await
        .unwrap();

    let ws_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let ws_port = ws_listener.local_addr().unwrap().port();
    let ws_server = tokio::spawn(async move {
        if let Ok((stream, _)) = ws_listener.accept().await {
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            use futures_util::{SinkExt, StreamExt};
            if let Some(Ok(msg)) = ws.next().await {
                let _ = ws.send(msg).await;
            }
        }
    });

    // Separate HTTP and HTTPS upstream proxies to verify scheme-aware routing for `ws://` vs `wss://`.
    let http_proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http_proxy_port = http_proxy.local_addr().unwrap().port();
    let saw_http = Arc::new(AtomicUsize::new(0));
    let saw_http_c = saw_http.clone();
    let http_proxy_task = tokio::spawn(async move {
        if let Ok((mut client, _)) = http_proxy.accept().await {
            let (head, _) = read_http_head(&mut client).await.unwrap();
            let head_str = String::from_utf8_lossy(&head);
            assert!(head_str.starts_with(&format!("CONNECT ws.example.invalid:{ws_port}")));
            assert!(
                !head_str.to_ascii_lowercase().contains("x-crewden-target-scheme"),
                "internal broker hint header must never leak upstream: {head_str}"
            );
            saw_http_c.fetch_add(1, Ordering::SeqCst);
            let mut target = TcpStream::connect(("127.0.0.1", ws_port)).await.unwrap();
            client
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .unwrap();
            let _ = tokio::io::copy_bidirectional(&mut client, &mut target).await;
        }
    });

    let https_proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let https_proxy_port = https_proxy.local_addr().unwrap().port();
    let saw_https = Arc::new(AtomicUsize::new(0));
    let saw_https_c = saw_https.clone();
    let https_proxy_task = tokio::spawn(async move {
        if let Ok((mut client, _)) = https_proxy.accept().await {
            let _ = read_http_head(&mut client).await;
            saw_https_c.fetch_add(1, Ordering::SeqCst);
            let _ = client
                .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
                .await;
        }
    });

    mgr.apply_system_proxy_snapshot(SystemProxySnapshot {
        enabled: true,
        http_url: Some(format!("http://127.0.0.1:{http_proxy_port}")),
        https_url: Some(format!("http://127.0.0.1:{https_proxy_port}")),
        socks_url: None,
        bypass_list: String::new(),
        pac_detected: false,
    });

    // Direct route resolution checks.
    match mgr.resolve_route("ws", "ws.example.invalid", ws_port) {
        ResolvedRoute::Upstream { port, .. } => assert_eq!(port, http_proxy_port),
        other => panic!("expected http proxy for ws://, got {other:?}"),
    }
    match mgr.resolve_route("wss", "ws.example.invalid", 443) {
        ResolvedRoute::Upstream { port, .. } => assert_eq!(port, https_proxy_port),
        other => panic!("expected https proxy for wss://, got {other:?}"),
    }

    // End-to-end plaintext `ws://` via `connect_ws` hits `http_proxy`, NOT `https_proxy`.
    let req = ws_request_from_url(&format!("ws://ws.example.invalid:{ws_port}/im/ws/user"), None)
        .unwrap();
    let mut ws = mgr.connect_ws(req, false).await.unwrap();
    use futures_util::{SinkExt, StreamExt};
    ws.send(tokio_tungstenite::tungstenite::Message::Text("split-ws".into()))
        .await
        .unwrap();
    let reply = ws.next().await.unwrap().unwrap();
    assert_eq!(reply.into_text().unwrap(), "split-ws");
    assert_eq!(saw_http.load(Ordering::SeqCst), 1);
    assert_eq!(saw_https.load(Ordering::SeqCst), 0);

    // End-to-end `wss://` via `connect_ws` routes to `https_proxy` (which returns 502).
    let wss_req = ws_request_from_url("wss://wss.example.invalid:443/im/ws/user", None).unwrap();
    assert!(mgr.connect_ws(wss_req, false).await.is_err());
    assert_eq!(saw_https.load(Ordering::SeqCst), 1);

    http_proxy_task.abort();
    https_proxy_task.abort();
    ws_server.abort();
    mgr.shutdown_and_cleanup();
}

#[tokio::test]
async fn ws_connect_and_socks5_handshakes_enforce_bounded_timeouts_against_blackhole_peers() {
    let (_tmp, paths) = test_paths();
    let cfg = PersistedHostConfig::default();
    let mgr = ProxyManager::start(paths, &cfg, "gen-timeouts".into(), false)
        .await
        .unwrap();

    // 1. Black-hole TCP peer for direct WS connect: accepts socket and never replies.
    let blackhole_ws = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let bh_ws_port = blackhole_ws.local_addr().unwrap().port();
    let _bh_ws_task = tokio::spawn(async move {
        if let Ok((_sock, _)) = blackhole_ws.accept().await {
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
    });
    let req = ws_request_from_url(&format!("ws://127.0.0.1:{bh_ws_port}/im/ws/user"), None).unwrap();
    let err = mgr
        .connect_ws_with_timeout(req, true, Duration::from_millis(150))
        .await
        .unwrap_err();
    assert!(
        matches!(err, WsConnectError::Transport(ref msg) if msg.contains("timed out")),
        "expected WS timeout error, got: {err}"
    );

    // 2. Black-hole SOCKS5 proxy: accepts socket and never sends method selection.
    let blackhole_socks = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let bh_socks_port = blackhole_socks.local_addr().unwrap().port();
    let _bh_socks_task = tokio::spawn(async move {
        if let Ok((_sock, _)) = blackhole_socks.accept().await {
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
    });
    let socks_err = connect_socks5_with_timeout(
        "127.0.0.1",
        bh_socks_port,
        "example.invalid",
        443,
        None,
        Duration::from_millis(150),
    )
    .await
    .unwrap_err();
    assert!(
        matches!(socks_err, Socks5Error::ConnectFailed(ref msg) if msg.contains("timed out")),
        "expected SOCKS5 timeout error, got: {socks_err}"
    );

    // 3. Black-hole upstream HTTP proxy via LocalProxyBroker (`bypass_direct = false`).
    let blackhole_proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let bh_proxy_port = blackhole_proxy.local_addr().unwrap().port();
    let _bh_proxy_task = tokio::spawn(async move {
        if let Ok((_sock, _)) = blackhole_proxy.accept().await {
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
    });
    mgr.apply_system_proxy_snapshot(SystemProxySnapshot {
        enabled: true,
        http_url: Some(format!("http://127.0.0.1:{bh_proxy_port}")),
        https_url: Some(format!("http://127.0.0.1:{bh_proxy_port}")),
        socks_url: None,
        bypass_list: String::new(),
        pac_detected: false,
    });
    let proxied_req =
        ws_request_from_url("ws://blackhole.example.invalid:80/im/ws/user", None).unwrap();
    let proxied_err = mgr
        .connect_ws_with_timeout(proxied_req, false, Duration::from_millis(200))
        .await
        .unwrap_err();
    assert!(
        matches!(proxied_err, WsConnectError::Transport(ref msg) if msg.contains("timed out")),
        "expected proxied WS timeout error, got: {proxied_err}"
    );

    mgr.shutdown_and_cleanup();
}
