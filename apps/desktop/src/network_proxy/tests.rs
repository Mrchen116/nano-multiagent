use super::*;
use tokio::net::TcpStream;
use crate::config::{DesktopCliOptions, DesktopPaths, PersistedHostConfig};
use crate::network_proxy::os_proxy::{parse_windows_internet_settings, SystemProxySnapshot};
use crate::network_proxy::parse::{
    is_loopback_host, redact_url_credentials, should_bypass_proxy, split_proxy_url, ProxyProtocol,
};
use std::sync::atomic::{AtomicUsize, Ordering};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn isolated_paths() -> (TempDir, DesktopPaths) {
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
fn parses_http_https_socks5_and_redacts_credentials() {
    let parsed = split_proxy_url("socks5://w00123:P@ss:123@127.0.0.1:1080").unwrap();
    assert_eq!(parsed.protocol, ProxyProtocol::Socks5);
    assert_eq!(parsed.origin, "socks5://127.0.0.1:1080");
    assert_eq!(parsed.username.as_deref(), Some("w00123"));
    assert_eq!(parsed.password.as_deref(), Some("P@ss:123"));

    assert_eq!(
        split_proxy_url("socks://127.0.0.1:1080").unwrap_err().code,
        "invalid_proxy_scheme"
    );
    assert_eq!(
        split_proxy_url("socks4://127.0.0.1:1080").unwrap_err().code,
        "invalid_proxy_scheme"
    );
    assert_eq!(
        split_proxy_url("http://proxy.corp/foo@bar").unwrap_err().code,
        "invalid_proxy_url"
    );
    assert_eq!(
        redact_url_credentials("err via socks5://alice:My@Sec@10.0.0.1:1080/x and http://u:p@h:80"),
        "err via socks5://alice:[redacted]@10.0.0.1:1080/x and http://u:[redacted]@h:80"
    );
}

#[test]
fn bypass_matcher_handles_cidr_macos_shorthand_windows_local_and_lan() {
    assert!(is_loopback_host("127.0.0.42"));
    assert!(is_loopback_host("sub.localhost"));
    assert!(is_loopback_host("::1"));
    assert!(!is_loopback_host("example.com"));

    let rules = ["10.0.0.0/8,169.254/16,192.168.*,*.corp.internal,<local>,api.example.com:8443"];
    let lan = vec!["172.16.5.9".to_string()];

    assert!(should_bypass_proxy("127.0.0.1", 8080, &rules, &lan));
    assert!(should_bypass_proxy("172.16.5.9", 8011, &rules, &lan));
    assert!(should_bypass_proxy("10.20.30.40", 443, &rules, &lan));
    assert!(should_bypass_proxy("169.254.12.34", 80, &rules, &lan));
    assert!(should_bypass_proxy("192.168.1.99", 80, &rules, &lan));
    assert!(should_bypass_proxy("git.corp.internal", 443, &rules, &lan));
    assert!(should_bypass_proxy("intranet", 80, &rules, &lan));
    assert!(should_bypass_proxy("api.example.com", 8443, &rules, &lan));
    assert!(!should_bypass_proxy("api.example.com", 443, &rules, &lan));
    assert!(!should_bypass_proxy("github.com", 443, &rules, &lan));
}

#[test]
fn parses_windows_internet_settings_formats() {
    let single = parse_windows_internet_settings(
        1,
        Some("127.0.0.1:7890"),
        Some("localhost;127.*;<local>"),
        None,
    );
    assert!(single.enabled);
    assert_eq!(single.http_url.as_deref(), Some("http://127.0.0.1:7890"));
    assert_eq!(single.https_url.as_deref(), Some("http://127.0.0.1:7890"));
    assert_eq!(single.bypass_list, "localhost,127.*,<local>");
    assert!(!single.pac_detected);

    let per_proto = parse_windows_internet_settings(
        1,
        Some("http=proxy.corp:8080;https=proxy.corp:8443;socks=127.0.0.1:1080"),
        Some("*.corp;<local>"),
        None,
    );
    assert!(per_proto.enabled);
    assert_eq!(per_proto.http_url.as_deref(), Some("http://proxy.corp:8080"));
    assert_eq!(per_proto.https_url.as_deref(), Some("http://proxy.corp:8443"));
    assert_eq!(per_proto.socks_url.as_deref(), Some("socks5://127.0.0.1:1080"));

    let pac_only = parse_windows_internet_settings(
        0,
        None,
        None,
        Some("http://it.corp/proxy.pac"),
    );
    assert!(!pac_only.enabled);
    assert!(pac_only.pac_detected);
}

#[tokio::test]
async fn startup_migration_preserves_legacy_manual_proxy_without_modifying_config_yaml() {
    let (_tmp, paths) = isolated_paths();
    let cfg = PersistedHostConfig {
        im_origin: "https://im.example.com".into(),
        ..PersistedHostConfig::default()
    };
    let legacy_path = paths.connection_config_path("https://im.example.com").unwrap();
    fs::create_dir_all(legacy_path.parent().unwrap()).unwrap();
    let original_yaml = "\
im_service:
  url: https://im.example.com
gateway:
  environment:
    NODE_USE_ENV_PROXY: \"1\"
    HTTPS_PROXY: \"http://w00123:P%40ss%3A1@proxy.corp:8080\"
    NO_PROXY: \"localhost,127.0.0.1,.corp\"
";
    fs::write(&legacy_path, original_yaml).unwrap();

    let mgr = ProxyManager::start(paths.clone(), &cfg, "gen-1".into(), false)
        .await
        .unwrap();
    let snap = mgr.snapshot_json();
    assert_eq!(snap["mode"], "manual");
    assert_eq!(snap["manual"]["url"], "http://proxy.corp:8080");
    assert_eq!(snap["manual"]["username"], "w00123");
    assert_eq!(snap["manual"]["has_password"], true);
    assert_eq!(snap["manual"]["no_proxy"], "localhost,127.0.0.1,.corp");
    assert!(snap["manual"].get("password").is_none());

    // Original config.yaml must remain completely untouched for rollback safety.
    assert_eq!(fs::read_to_string(&legacy_path).unwrap(), original_yaml);

    // Subsequent startup reads network-proxy.json idempotently.
    mgr.shutdown_and_cleanup();
    let mgr2 = ProxyManager::start(paths, &cfg, "gen-2".into(), false)
        .await
        .unwrap();
    assert_eq!(mgr2.snapshot_json()["mode"], "manual");
    assert_eq!(mgr2.snapshot_json()["manual"]["has_password"], true);
    mgr2.shutdown_and_cleanup();
}

#[tokio::test]
async fn revision_stays_stable_on_os_events_and_leaving_manual_clears_password() {
    let (_tmp, paths) = isolated_paths();
    let cfg = PersistedHostConfig::default();
    let mgr = ProxyManager::start(paths, &cfg, "gen-rev".into(), false)
        .await
        .unwrap();

    assert_eq!(mgr.snapshot_json()["mode"], "system");
    let rev1 = mgr.snapshot_json()["revision"].as_i64().unwrap();

    // OS system proxy updates & 407 detections must NOT bump revision.
    mgr.apply_system_proxy_snapshot(SystemProxySnapshot {
        enabled: true,
        http_url: Some("http://127.0.0.1:7895".into()),
        https_url: Some("http://127.0.0.1:7895".into()),
        socks_url: None,
        bypass_list: "localhost".into(),
        pac_detected: false,
    });
    mgr.record_auth_required(AuthSource::System, "http://127.0.0.1:7895", Some("Corp".into()));
    assert_eq!(mgr.snapshot_json()["revision"].as_i64().unwrap(), rev1);
    assert_eq!(mgr.snapshot_json()["auth_required"]["source"], "system");

    // Save manual authenticated proxy using expected_revision=rev1 (must succeed!).
    let updated = mgr
        .update_config(UpdateNetworkProxyBody {
            expected_revision: Some(rev1),
            mode: ProxyMode::Manual,
            manual: Some(ManualProxyInput {
                url: "http://proxy.corp:8080".into(),
                no_proxy: "localhost".into(),
                username: Some("alice".into()),
                password: Some("s3cr3t!".into()),
                clear_password: None,
            }),
            system_auth: None,
        })
        .unwrap();
    assert_eq!(updated["revision"], rev1 + 1);
    assert_eq!(updated["manual"]["has_password"], true);
    assert!(updated["auth_required"].is_null());

    // Stale expected_revision is rejected with 409 proxy_conflict.
    let conflict = mgr
        .update_config(UpdateNetworkProxyBody {
            expected_revision: Some(rev1),
            mode: ProxyMode::Direct,
            manual: None,
            system_auth: None,
        })
        .unwrap_err();
    assert_eq!(conflict.0, StatusCode::CONFLICT);
    assert_eq!(conflict.1, "proxy_conflict");

    // Switching away from manual clears saved manual password.
    let direct = mgr
        .update_config(UpdateNetworkProxyBody {
            expected_revision: Some(rev1 + 1),
            mode: ProxyMode::Direct,
            manual: None,
            system_auth: None,
        })
        .unwrap();
    assert_eq!(direct["mode"], "direct");
    assert_eq!(direct["manual"]["has_password"], false);
    mgr.shutdown_and_cleanup();
}

#[tokio::test]
async fn broker_enforces_local_token_blocks_self_loop_and_routes_http_407_and_socks5() {
    let (_tmp, paths) = isolated_paths();
    let cfg = PersistedHostConfig::default();
    let mgr = ProxyManager::start(paths, &cfg, "gen-e2e".into(), false)
        .await
        .unwrap();
    let broker_port = mgr.broker_port();

    // 1. Unauthorized local process probing Broker gets 407.
    let mut unauth = TcpStream::connect(("127.0.0.1", broker_port)).await.unwrap();
    unauth
        .write_all(b"CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n")
        .await
        .unwrap();
    let mut unauth_resp = vec![0u8; 256];
    let n = unauth.read(&mut unauth_resp).await.unwrap();
    assert!(
        std::str::from_utf8(&unauth_resp[..n])
            .unwrap()
            .starts_with("HTTP/1.1 407"),
        "expected 407 for unauthorized local probe"
    );

    // 2. Self-loop CONNECT to broker's own port gets 403.
    let mut loop_sock = TcpStream::connect(("127.0.0.1", broker_port)).await.unwrap();
    let req = format!(
        "CONNECT 127.0.0.1:{broker_port} HTTP/1.1\r\nHost: 127.0.0.1:{broker_port}\r\nProxy-Authorization: {}\r\n\r\n",
        mgr.expected_local_proxy_auth_header()
    );
    loop_sock.write_all(req.as_bytes()).await.unwrap();
    let mut loop_resp = vec![0u8; 256];
    let n = loop_sock.read(&mut loop_resp).await.unwrap();
    assert!(
        std::str::from_utf8(&loop_resp[..n])
            .unwrap()
            .starts_with("HTTP/1.1 403"),
        "expected 403 for broker self-loop"
    );

    // 3. Synthetic HTTP upstream proxy requiring Basic auth (`corp:pass123`) -> triggers 407 then succeeds!
    let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream_port = upstream_listener.local_addr().unwrap().port();
    let upstream_hits = Arc::new(AtomicUsize::new(0));
    let hits_clone = upstream_hits.clone();
    let expected_up_auth = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(b"corp:pass123")
    );
    let local_token_leak_check = mgr.expected_local_proxy_auth_header();

    let upstream_task = tokio::spawn(async move {
        loop {
            let Ok((mut s, _)) = upstream_listener.accept().await else {
                break;
            };
            let exp = expected_up_auth.clone();
            let local_tok = local_token_leak_check.clone();
            let hits = hits_clone.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 4096];
                let n = s.read(&mut buf).await.unwrap_or(0);
                let text = String::from_utf8_lossy(&buf[..n]).to_string();
                assert!(
                    !text.contains(&local_tok),
                    "Local broker token must NEVER leak to upstream proxy!"
                );
                let has_valid = text.lines().any(|l| {
                    l.to_ascii_lowercase().starts_with("proxy-authorization:")
                        && l.split_once(':')
                            .map(|(_, v)| v.trim() == exp)
                            .unwrap_or(false)
                });
                if !has_valid {
                    let _ = s
                        .write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"CorpNet\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                        .await;
                    return;
                }
                hits.fetch_add(1, Ordering::SeqCst);
                let _ = s
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nproxied")
                    .await;
            });
        }
    });

    // Configure System mode pointing to the synthetic authenticated HTTP proxy (no creds yet).
    let up_origin = format!("http://127.0.0.1:{upstream_port}");
    mgr.apply_system_proxy_snapshot(SystemProxySnapshot {
        enabled: true,
        http_url: Some(up_origin.clone()),
        https_url: Some(up_origin.clone()),
        socks_url: None,
        bypass_list: String::new(),
        pac_detected: false,
    });

    let client = mgr
        .build_reqwest_client(reqwest::redirect::Policy::none(), Duration::from_secs(5), None)
        .unwrap();
    // Target non-loopback hostname so reqwest routes through Broker.
    let res407 = client.get("http://probe.example.invalid/test").send().await.unwrap();
    assert_eq!(res407.status(), reqwest::StatusCode::BAD_GATEWAY);
    let snap = mgr.snapshot_json();
    assert_eq!(snap["auth_required"]["source"], "system");
    assert_eq!(snap["auth_required"]["proxy_url"], up_origin);
    assert_eq!(snap["auth_required"]["realm"], "CorpNet");

    // Save origin-bound system proxy credentials -> request immediately succeeds without restart!
    mgr.update_config(UpdateNetworkProxyBody {
        expected_revision: None,
        mode: ProxyMode::System,
        manual: None,
        system_auth: Some(SystemProxyAuthInput {
            proxy_url: up_origin.clone(),
            username: Some("corp".into()),
            password: Some("pass123".into()),
            clear_password: None,
        }),
    })
    .unwrap();
    let res_ok = client.get("http://probe.example.invalid/test").send().await.unwrap();
    assert_eq!(res_ok.status(), reqwest::StatusCode::OK);
    assert_eq!(res_ok.text().await.unwrap(), "proxied");
    assert_eq!(upstream_hits.load(Ordering::SeqCst), 1);
    assert!(mgr.snapshot_json()["auth_required"].is_null());

    // 4. Synthetic SOCKS5 server verifying ATYP=0x03 (remote DNS) and RFC 1929 auth!
    let socks_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let socks_port = socks_listener.local_addr().unwrap().port();
    let socks_saw_domain = Arc::new(std::sync::Mutex::new(String::new()));
    let domain_cap = socks_saw_domain.clone();
    let socks_task = tokio::spawn(async move {
        if let Ok((mut s, _)) = socks_listener.accept().await {
            let mut g = [0u8; 4];
            s.read_exact(&mut g).await.unwrap();
            assert_eq!(g[0], 0x05);
            // Select username/password method 0x02
            s.write_all(&[0x05, 0x02]).await.unwrap();
            let mut v = [0u8; 2];
            s.read_exact(&mut v).await.unwrap();
            let mut u = vec![0u8; v[1] as usize];
            s.read_exact(&mut u).await.unwrap();
            let mut plen = [0u8; 1];
            s.read_exact(&mut plen).await.unwrap();
            let mut p = vec![0u8; plen[0] as usize];
            s.read_exact(&mut p).await.unwrap();
            assert_eq!(std::str::from_utf8(&u).unwrap(), "sockuser");
            assert_eq!(std::str::from_utf8(&p).unwrap(), "sockpass");
            s.write_all(&[0x01, 0x00]).await.unwrap();

            let mut head = [0u8; 4];
            s.read_exact(&mut head).await.unwrap();
            assert_eq!(head[0], 0x05);
            assert_eq!(head[1], 0x01); // CONNECT
            assert_eq!(head[3], 0x03); // ATYP=0x03 domain (remote DNS!)
            let mut dlen = [0u8; 1];
            s.read_exact(&mut dlen).await.unwrap();
            let mut domain = vec![0u8; dlen[0] as usize];
            s.read_exact(&mut domain).await.unwrap();
            let mut port_bytes = [0u8; 2];
            s.read_exact(&mut port_bytes).await.unwrap();
            *domain_cap.lock().unwrap() = String::from_utf8(domain).unwrap();

            // Reply succeeded
            s.write_all(&[0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 80])
                .await
                .unwrap();
            // Handle tunneled HTTP request
            let mut req_buf = vec![0u8; 1024];
            let _ = s.read(&mut req_buf).await;
            let _ = s
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nsocks!")
                .await;
        }
    });

    mgr.update_config(UpdateNetworkProxyBody {
        expected_revision: None,
        mode: ProxyMode::Manual,
        manual: Some(ManualProxyInput {
            url: format!("socks5://127.0.0.1:{socks_port}"),
            no_proxy: String::new(),
            username: Some("sockuser".into()),
            password: Some("sockpass".into()),
            clear_password: None,
        }),
        system_auth: None,
    })
    .unwrap();
    let res_socks = client
        .get("http://remote-dns-only.invalid/hello")
        .send()
        .await
        .unwrap();
    assert_eq!(res_socks.status(), reqwest::StatusCode::OK);
    assert_eq!(res_socks.text().await.unwrap(), "socks!");
    assert_eq!(
        *socks_saw_domain.lock().unwrap(),
        "remote-dns-only.invalid"
    );

    upstream_task.abort();
    socks_task.abort();
    mgr.shutdown_and_cleanup();
}

#[tokio::test]
async fn ws_connect_tunnels_through_broker_and_upstream_http_connect_proxy() {
    let (_tmp, paths) = isolated_paths();
    let cfg = PersistedHostConfig::default();
    let mgr = ProxyManager::start(paths, &cfg, "gen-ws".into(), false)
        .await
        .unwrap();

    // Local WS echo server.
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

    // Synthetic HTTP CONNECT proxy redirecting non-loopback `ws.example.invalid:ws_port` -> `127.0.0.1:ws_port`.
    let proxy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy_port = proxy_listener.local_addr().unwrap().port();
    let saw_connect = Arc::new(AtomicUsize::new(0));
    let saw_clone = saw_connect.clone();
    let proxy_task = tokio::spawn(async move {
        if let Ok((mut client, _)) = proxy_listener.accept().await {
            let mut buf = vec![0u8; 1024];
            let n = client.read(&mut buf).await.unwrap();
            let head = String::from_utf8_lossy(&buf[..n]);
            assert!(head.starts_with(&format!("CONNECT ws.example.invalid:{ws_port}")));
            saw_clone.fetch_add(1, Ordering::SeqCst);
            let mut target = TcpStream::connect(("127.0.0.1", ws_port)).await.unwrap();
            client
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .unwrap();
            let _ = tokio::io::copy_bidirectional(&mut client, &mut target).await;
        }
    });

    mgr.update_config(UpdateNetworkProxyBody {
        expected_revision: None,
        mode: ProxyMode::Manual,
        manual: Some(ManualProxyInput {
            url: format!("http://127.0.0.1:{proxy_port}"),
            no_proxy: String::new(),
            username: None,
            password: None,
            clear_password: None,
        }),
        system_auth: None,
    })
    .unwrap();

    let req = ws_request_from_url(&format!("ws://ws.example.invalid:{ws_port}/im/ws/user"), None).unwrap();
    let mut ws = mgr.connect_ws(req, false).await.unwrap();
    use futures_util::{SinkExt, StreamExt};
    ws.send(tokio_tungstenite::tungstenite::Message::Text("ping-via-proxy".into()))
        .await
        .unwrap();
    let reply = ws.next().await.unwrap().unwrap();
    assert_eq!(reply.into_text().unwrap(), "ping-via-proxy");
    assert_eq!(saw_connect.load(Ordering::SeqCst), 1);

    proxy_task.abort();
    ws_server.abort();
    mgr.shutdown_and_cleanup();
}

#[tokio::test]
async fn host_http_network_proxy_endpoints_and_context_roundtrip() {
    let (_tmp, paths) = isolated_paths();
    let cfg = PersistedHostConfig {
        im_origin: "http://127.0.0.1:9".into(),
        ..PersistedHostConfig::default()
    };
    crate::config::write_private_json(&paths.host_config_path(), &cfg).unwrap();

    let host = crate::host_server::start_host_server_full(
        paths.clone(),
        None,
        None,
        None,
        None,
        Arc::new(crate::notifications::NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let origin = format!("http://127.0.0.1:{}", host.port);
    let cookie = format!("__crewden_desktop_cap={}", host.state.cap_token);
    let client = reqwest::Client::builder().no_proxy().build().unwrap();

    // Unauthenticated request rejected with 403.
    let unauth = crate::host_server::desktop_http::NETWORK_PROXY
        .request(&client, &origin)
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), reqwest::StatusCode::FORBIDDEN);

    // GET /desktop/v1/network-proxy returns default system mode.
    let get_res = crate::host_server::desktop_http::NETWORK_PROXY
        .request(&client, &origin)
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(get_res.status(), reqwest::StatusCode::OK);
    let snap: Value = get_res.json().await.unwrap();
    assert_eq!(snap["mode"], "system");
    let rev = snap["revision"].as_i64().unwrap();

    // PUT /desktop/v1/network-proxy switches to manual socks5 with credentials -> no password echo.
    let put_res = crate::host_server::desktop_http::UPDATE_NETWORK_PROXY
        .request(
            &client,
            &origin,
            &json!({
                "expected_revision": rev,
                "mode": "manual",
                "manual": {
                    "url": "socks5://127.0.0.1:1080",
                    "no_proxy": "localhost",
                    "username": "alice",
                    "password": "MySecretPassword!"
                }
            }),
        )
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(put_res.status(), reqwest::StatusCode::OK);
    let updated: Value = put_res.json().await.unwrap();
    assert_eq!(updated["mode"], "manual");
    assert_eq!(updated["manual"]["url"], "socks5://127.0.0.1:1080");
    assert_eq!(updated["manual"]["has_password"], true);
    assert!(updated["manual"].get("password").is_none());
    assert_eq!(updated["effective"]["route"], "manual_proxy");
    assert_eq!(updated["effective"]["protocol"], "socks5");

    // GET /desktop/v1/context embeds network_proxy_effective and network_proxy_auth_required.
    let ctx_res = crate::host_server::desktop_http::CONTEXT
        .request(&client, &origin)
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(ctx_res.status(), reqwest::StatusCode::OK);
    let ctx: Value = ctx_res.json().await.unwrap();
    assert_eq!(ctx["network_proxy_effective"]["mode"], "manual");
    assert_eq!(ctx["network_proxy_effective"]["route"], "manual_proxy");
    assert_eq!(ctx["network_proxy_effective"]["display_url"], "socks5://127.0.0.1:1080");
    assert!(ctx["network_proxy_auth_required"].is_null());

    host.state.network_proxy.shutdown_and_cleanup();
}

#[tokio::test]
async fn real_node_dsh_web_fetch_hot_switches_http_and_socks5_without_leaking_real_password() {
    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_path_buf();
    let node_cwd = if repo_root
        .join("node_modules/.pnpm/node_modules/@deepseek-ai/dsh-http-proxy")
        .exists()
        && repo_root
            .join("node_modules/.pnpm/node_modules/@deepseek-ai/dsh-web-fetch-http")
            .exists()
    {
        repo_root.join("node_modules/.pnpm")
    } else if repo_root
        .join("node_modules/@deepseek-ai/dsh-http-proxy")
        .exists()
    {
        repo_root.clone()
    } else {
        panic!(
            "DSH packages not installed under {}; run pnpm install before cargo test",
            repo_root.display()
        );
    };

    let (_tmp, paths) = isolated_paths();
    let cfg = PersistedHostConfig::default();
    let mgr = ProxyManager::start(paths, &cfg, "gen-dsh-e2e".into(), false)
        .await
        .unwrap();

    // Upstream 1: authenticated HTTP proxy (`corp:CorpRealSecret!`) returning HTML page.
    let http_proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http_port = http_proxy.local_addr().unwrap().port();
    let exp_http_auth = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(b"corp:CorpRealSecret!")
    );
    let http_task = tokio::spawn(async move {
        if let Ok((mut s, _)) = http_proxy.accept().await {
            let mut buf = vec![0u8; 4096];
            let n = s.read(&mut buf).await.unwrap_or(0);
            let head = String::from_utf8_lossy(&buf[..n]);
            assert!(
                head.contains(&exp_http_auth),
                "HTTP upstream did not receive real Basic auth"
            );
            let body = "<html><body><h1>HTTP Proxy Page</h1></body></html>";
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = s.write_all(resp.as_bytes()).await;
        }
    });

    // Upstream 2: authenticated SOCKS5 proxy (`suser:SocksRealSecret!`) returning HTML page.
    let socks_proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let socks_port = socks_proxy.local_addr().unwrap().port();
    let socks_task = tokio::spawn(async move {
        if let Ok((mut s, _)) = socks_proxy.accept().await {
            let mut g = [0u8; 4];
            s.read_exact(&mut g).await.unwrap();
            s.write_all(&[0x05, 0x02]).await.unwrap();
            let mut v = [0u8; 2];
            s.read_exact(&mut v).await.unwrap();
            let mut u = vec![0u8; v[1] as usize];
            s.read_exact(&mut u).await.unwrap();
            let mut plen = [0u8; 1];
            s.read_exact(&mut plen).await.unwrap();
            let mut p = vec![0u8; plen[0] as usize];
            s.read_exact(&mut p).await.unwrap();
            assert_eq!(std::str::from_utf8(&u).unwrap(), "suser");
            assert_eq!(std::str::from_utf8(&p).unwrap(), "SocksRealSecret!");
            s.write_all(&[0x01, 0x00]).await.unwrap();
            let mut h = [0u8; 4];
            s.read_exact(&mut h).await.unwrap();
            assert_eq!(h[3], 0x03); // remote DNS
            let mut dlen = [0u8; 1];
            s.read_exact(&mut dlen).await.unwrap();
            let mut dom = vec![0u8; dlen[0] as usize];
            s.read_exact(&mut dom).await.unwrap();
            let mut pb = [0u8; 2];
            s.read_exact(&mut pb).await.unwrap();
            s.write_all(&[0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 80])
                .await
                .unwrap();
            let mut req_buf = vec![0u8; 2048];
            let _ = s.read(&mut req_buf).await;
            let body = "<html><body><h1>SOCKS5 Proxy Page</h1></body></html>";
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = s.write_all(resp.as_bytes()).await;
        }
    });

    // Start in Manual HTTP authenticated proxy mode.
    mgr.update_config(UpdateNetworkProxyBody {
        expected_revision: None,
        mode: ProxyMode::Manual,
        manual: Some(ManualProxyInput {
            url: format!("http://127.0.0.1:{http_port}"),
            no_proxy: String::new(),
            username: Some("corp".into()),
            password: Some("CorpRealSecret!".into()),
            clear_password: None,
        }),
        system_auth: None,
    })
    .unwrap();

    // Spawn ONE Node child running real DSH `installProxyFromEnvironment` + `HttpFetchProvider`,
    // executing two fetches across a live hot-switch from HTTP proxy -> SOCKS5 proxy without restarting!
    let script = r#"
import readline from 'node:readline';
import { installProxyFromEnvironment } from '@deepseek-ai/dsh-http-proxy';
import { HttpFetchProvider } from '@deepseek-ai/dsh-web-fetch-http';

const envSnapshot = JSON.stringify(process.env);
if (envSnapshot.includes('CorpRealSecret!') || envSnapshot.includes('SocksRealSecret!')) {
  throw new Error('Real upstream proxy password leaked into child process.env!');
}
const envMap = new Map(Object.entries(process.env).filter(([, v]) => v !== undefined).map(([k, v]) => [k, { value: v }]));
await installProxyFromEnvironment(envMap, () => {});
const fetcher = new HttpFetchProvider({ timeoutMs: 5000, maxRedirects: 3, maxBytes: 1024 * 1024, userAgent: 'crewden-test' });
const rl = readline.createInterface({ input: process.stdin });
for await (const line of rl) {
  const url = line.trim();
  if (!url) continue;
  const res = await fetcher.fetch({ url });
  const text = typeof res.content === 'string' ? res.content : (res.body?.content ?? JSON.stringify(res));
  process.stdout.write(JSON.stringify({ ok: true, content: text }) + '\n');
}
"#;
    let mut std_cmd = std::process::Command::new("node");
    std_cmd
        .current_dir(&node_cwd)
        .arg("--input-type=module")
        .arg("-e")
        .arg(script);
    // Simulate polluted parent env before apply_child_env strips it!
    std_cmd.env("HTTPS_PROXY", "http://127.0.0.1:1");
    mgr.apply_child_env(&mut std_cmd, None);

    let mut cmd = tokio::process::Command::from(std_cmd);
    cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = cmd.spawn().expect("spawn node for DSH web_fetch test");
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut reader = tokio::io::BufReader::new(stdout);

    // Fetch 1 -> hits authenticated HTTP proxy.
    use tokio::io::AsyncBufReadExt;
    stdin
        .write_all(b"http://fetch1.example.invalid/doc\n")
        .await
        .unwrap();
    stdin.flush().await.unwrap();
    let mut line1 = String::new();
    reader.read_line(&mut line1).await.unwrap();
    assert!(
        line1.contains("HTTP Proxy Page"),
        "expected HTTP proxy fetch result, got: {line1}"
    );

    // Hot-switch Broker in-place to authenticated SOCKS5 proxy (ZERO child restart!).
    mgr.update_config(UpdateNetworkProxyBody {
        expected_revision: None,
        mode: ProxyMode::Manual,
        manual: Some(ManualProxyInput {
            url: format!("socks5://127.0.0.1:{socks_port}"),
            no_proxy: String::new(),
            username: Some("suser".into()),
            password: Some("SocksRealSecret!".into()),
            clear_password: None,
        }),
        system_auth: None,
    })
    .unwrap();

    // Fetch 2 inside the EXACT SAME Node+DSH process -> immediately routes through SOCKS5!
    stdin
        .write_all(b"http://fetch2.example.invalid/doc\n")
        .await
        .unwrap();
    stdin.flush().await.unwrap();
    let mut line2 = String::new();
    reader.read_line(&mut line2).await.unwrap();
    assert!(
        line2.contains("SOCKS5 Proxy Page"),
        "expected SOCKS5 proxy fetch result, got: {line2}"
    );

    drop(stdin);
    let status = child.wait().await.unwrap();
    assert!(status.success());

    http_task.abort();
    socks_task.abort();
    mgr.shutdown_and_cleanup();
}

#[tokio::test]
async fn verified_lan_host_bypasses_upstream_proxy_and_chunked_http_post_succeeds_through_broker() {
    let (_tmp, paths) = isolated_paths();
    let mut cfg = PersistedHostConfig::default();
    cfg.im_origin = "http://192.168.50.8:8011".into();
    cfg.saved_workspaces.push(crate::config::SavedWorkspaceEntry {
        storage_key: "lan://550e8400-e29b-41d4-a716-446655440000".into(),
        mode: crate::config::DesktopWorkspaceMode::Remote,
        im_origin: "http://192.168.50.8:8011".into(),
        label: "Verified LAN".into(),
        keep_alive_in_background: false,
        last_used_at: 1,
        lan_im_id: None,
    });
    let mgr = ProxyManager::start(paths, &cfg, "gen-lan-chunked".into(), false)
        .await
        .unwrap();

    // 1. Upstream HTTP proxy that echoes back chunked POST body AND asserts verified LAN host never hits it.
    let upstream_proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream_port = upstream_proxy.local_addr().unwrap().port();
    let upstream_task = tokio::spawn(async move {
        if let Ok((mut s, _)) = upstream_proxy.accept().await {
            let mut buf = Vec::new();
            let mut tmp = [0u8; 1024];
            loop {
                match tokio::time::timeout(std::time::Duration::from_secs(3), s.read(&mut tmp)).await {
                    Ok(Ok(0)) | Err(_) => break,
                    Ok(Ok(n)) => {
                        buf.extend_from_slice(&tmp[..n]);
                        if buf.windows(5).any(|w| w == b"0\r\n\r\n") {
                            break;
                        }
                    }
                    Ok(Err(_)) => break,
                }
            }
            let received = String::from_utf8_lossy(&buf).to_string();
            let body = format!("chunked-ok:{}", received.contains("hello-chunked-body"));
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = s.write_all(resp.as_bytes()).await;
        }
    });

    mgr.update_config(UpdateNetworkProxyBody {
        expected_revision: None,
        mode: ProxyMode::Manual,
        manual: Some(ManualProxyInput {
            url: format!("http://127.0.0.1:{upstream_port}"),
            no_proxy: String::new(),
            username: None,
            password: None,
            clear_password: None,
        }),
        system_auth: None,
    })
    .unwrap();

    // Verify `sync_verified_lan_direct_hosts` bypassed `192.168.50.8` directly (not routed to upstream proxy).
    match mgr.resolve_route("http", "192.168.50.8", 8011) {
        ResolvedRoute::Direct => {}
        other => panic!("expected verified lan:// host to resolve Direct, got {other:?}"),
    }
    // Unverified host still routes through upstream proxy.
    match mgr.resolve_route("http", "192.168.50.99", 8011) {
        ResolvedRoute::Upstream { .. } => {}
        other => panic!("expected non-verified host to resolve Upstream, got {other:?}"),
    }

    // Verify system_auth rejects mismatched origin with `system_proxy_origin_mismatch`.
    let mismatch = mgr.update_config(UpdateNetworkProxyBody {
        expected_revision: None,
        mode: ProxyMode::System,
        manual: None,
        system_auth: Some(SystemProxyAuthInput {
            proxy_url: "http://127.0.0.1:9999".into(),
            username: Some("u".into()),
            password: Some("p".into()),
            clear_password: None,
        }),
    });
    assert_eq!(mismatch.unwrap_err().1, "system_proxy_origin_mismatch");

    // Re-enable manual proxy for chunked POST test.
    mgr.update_config(UpdateNetworkProxyBody {
        expected_revision: None,
        mode: ProxyMode::Manual,
        manual: Some(ManualProxyInput {
            url: format!("http://127.0.0.1:{upstream_port}"),
            no_proxy: String::new(),
            username: None,
            password: None,
            clear_password: None,
        }),
        system_auth: None,
    })
    .unwrap();

    // 2. Send a plain HTTP POST with `Transfer-Encoding: chunked` in two separate TCP writes.
    let mut client = TcpStream::connect(("127.0.0.1", mgr.broker_port()))
        .await
        .unwrap();
    let auth = mgr.expected_local_proxy_auth_header();
    let req_head = format!(
        "POST http://upload.example.invalid/item HTTP/1.1\r\nHost: upload.example.invalid\r\nProxy-Authorization: {auth}\r\nTransfer-Encoding: chunked\r\n\r\n"
    );
    client.write_all(req_head.as_bytes()).await.unwrap();
    client.flush().await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    let payload = b"hello-chunked-body";
    let chunk_wire = format!("{:x}\r\n{}\r\n0\r\n\r\n", payload.len(), "hello-chunked-body");
    client.write_all(chunk_wire.as_bytes()).await.unwrap();
    client.flush().await.unwrap();

    let mut resp = String::new();
    tokio::time::timeout(std::time::Duration::from_secs(3), client.read_to_string(&mut resp))
        .await
        .expect("chunked POST must not deadlock")
        .unwrap();
    assert!(
        resp.contains("chunked-ok:true"),
        "expected chunked body forwarded to upstream proxy, got: {resp}"
    );

    upstream_task.abort();
    mgr.shutdown_and_cleanup();
}
