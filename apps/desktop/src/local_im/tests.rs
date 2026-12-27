use super::configuration::write_private_bytes;
use super::lan::c_char_slice_to_string;
use super::lan::has_valid_ipv4_gateway_str;
use super::lan::rank_windows_lan_ipv4_candidates;
use super::lan::WindowsLanCandidate;
use super::process::matches_windows_solo_im_identity;
use super::readiness::parse_solo_startup_timeout;
use super::readiness::solo_health_poll_interval;
use super::readiness::solo_node_ready_poll_interval;
use super::readiness::DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS;
use super::readiness::DEFAULT_SOLO_NODE_READY_TIMEOUT_SECS;
use super::readiness::MAX_SOLO_STARTUP_TIMEOUT_SECS;
use super::readiness::MIN_SOLO_STARTUP_TIMEOUT_SECS;
use super::startup::start_and_rebootstrap_solo_im_process_with_timeout;
use super::*;
use crate::config::write_private_json;
use crate::config::DesktopPaths;
use crate::local_node::ActiveBundlePaths;
use serde_json::json;
use serde_json::Value;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;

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
    assert!(
        updated.contains("token: secret-runtime-token-xyz"),
        "{updated}"
    );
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
    let managed_node = r"C:\Users\Alice\AppData\Local\CrewdenDesktop\runtimes\abc123\node.exe";
    let foreign_node = r"C:\Program Files\nodejs\node.exe";
    let started_unix = 1_750_000_000u64;
    let exact_ticks = 116_444_736_000_000_000u64 + started_unix * 10_000_000 + 42;

    let modern = PersistedSoloImPid {
        pid: 4242,
        port: 18011,
        entry_path:
            r"C:\Users\Alice\AppData\Local\CrewdenDesktop\versions\v1\apps\im-server\lib\main.js"
                .into(),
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
fn windows_lan_candidates_exclude_gatewayless_virtual_switches_and_prioritize_physical_gateways() {
    use std::net::Ipv4Addr;

    let raw_c_str = [
        b'1' as i8, b'9' as i8, b'2' as i8, b'.' as i8, b'1' as i8, b'6' as i8, b'8' as i8,
        b'.' as i8, b'1' as i8, b'.' as i8, b'1' as i8, 0, b'x' as i8,
    ];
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
        vec![Ipv4Addr::new(192, 168, 10, 18), Ipv4Addr::new(10, 10, 0, 5)]
    );
}

#[test]
fn write_private_bytes_cleans_up_temp_file_when_target_is_a_directory() {
    let dir = tempfile::tempdir().unwrap();
    let target_file = dir.path().join("config.yaml");
    write_private_bytes(
        &target_file,
        b"im_service:\n  url: http://127.0.0.1:18011\n",
    )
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
    assert_eq!(
        progress.phase.map(SoloStartupPhase::as_str),
        Some("preparing_runtime")
    );
    assert!(progress.elapsed_ms().is_some());
    progress.set_phase(SoloStartupPhase::LaunchingIm);
    assert_eq!(
        progress.phase.map(SoloStartupPhase::as_str),
        Some("launching_im")
    );
    progress.set_phase(SoloStartupPhase::WaitingImReady);
    assert_eq!(
        progress.phase.map(SoloStartupPhase::as_str),
        Some("waiting_im_ready")
    );
    progress.set_phase(SoloStartupPhase::ConnectingNode);
    assert_eq!(
        progress.phase.map(SoloStartupPhase::as_str),
        Some("connecting_node")
    );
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

    // Cancel during health polling, after the new child has actually started.
    fs::remove_file(&spawned_pid_file).unwrap();
    let (cancel_tx, cancel_rx) = watch::channel(false);
    let cancel = async {
        tokio::time::timeout(Duration::from_secs(5), async {
            while !spawned_pid_file.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("child did not start before cancellation");
        cancel_tx.send(true).unwrap();
    };
    let (result, ()) = tokio::join!(
        start_and_rebootstrap_solo_im_process_with_timeout(
            &host.state,
            &bundle,
            Some(cancel_rx),
            Duration::from_secs(10),
        ),
        cancel,
    );
    assert!(matches!(result, Err(SoloStartFailure::Cancelled)));
    assert!(!paths.solo_im_pid_path().exists());
    let cancelled_pid = fs::read_to_string(&spawned_pid_file).unwrap();
    assert!(!crate::is_os_pid_alive(
        cancelled_pid.trim().parse().unwrap()
    ));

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

#[tokio::test]
async fn node_readiness_respects_connect_ack_and_requires_an_existing_gateway_to_be_connected() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(".gateway-state.json");
    let (_tx, rx) = watch::channel(true);
    let mut cancelled = Some(rx);

    // A ready acknowledgement is sufficient only before a state file exists.
    readiness::wait_for_node(&path, true, &mut cancelled)
        .await
        .unwrap();
    assert!(matches!(
        readiness::wait_for_node(&path, false, &mut cancelled).await,
        Err(SoloStartFailure::Cancelled)
    ));
    fs::write(&path, r#"{"ready":true,"connected":false}"#).unwrap();
    let (tx, rx) = watch::channel(false);
    let mut cancel = Some(rx);
    let (result, ()) = tokio::join!(readiness::wait_for_node(&path, true, &mut cancel), async {
        tokio::task::yield_now().await;
        tx.send(true).unwrap();
    },);
    assert!(matches!(result, Err(SoloStartFailure::Cancelled)));
    fs::write(&path, r#"{"ready":true,"connected":true}"#).unwrap();
    readiness::wait_for_node(&path, false, &mut None)
        .await
        .unwrap();
}

#[cfg(unix)]
#[test]
fn reap_persisted_solo_im_preserves_pid_file_when_termination_cannot_be_confirmed() {
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    let marker_arg = tmp.path().join("im-server-fake-marker.js");
    // Trailing `; true` prevents `/bin/sh -c` from exec-ing `sleep` and erasing argv[0] (`marker_arg`).
    let mut child = Command::new("/bin/sh")
        .args(["-c", "sleep 30; true", &marker_arg.to_string_lossy()])
        .spawn()
        .unwrap();
    let pid = child.id();
    let info = PersistedSoloImPid {
        pid,
        port: 18099,
        entry_path: marker_arg.to_string_lossy().to_string(),
        started_at: 1,
        command_hint: "im-server".to_string(),
        process_start: None,
        process_image: None,
    };
    write_private_json(&paths.solo_im_pid_path(), &info).unwrap();

    // Wait until the OS stably reports the shell process with `im-server` in its command line.
    let observe_deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < observe_deadline
        && !process::verify_solo_im_process_identity(&info, &paths)
    {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(
        process::verify_solo_im_process_identity(&info, &paths),
        "test child argv must retain im-server identity in process arguments"
    );

    // Simulate terminator failing to confirm exit -> `.solo-im.pid` MUST be preserved!
    let reaped_failed = reap_persisted_solo_im_with_terminator(&paths, |_, _| false);
    assert!(!reaped_failed);
    assert!(paths.solo_im_pid_path().is_file());

    // Reap the direct child on a helper thread so Unix doesn't leave a `<defunct>` zombie
    // while `terminate_os_pid_bounded` confirms exit.
    let waiter = std::thread::spawn(move || {
        let _ = child.wait();
    });
    let started = Instant::now();
    reap_persisted_solo_im(&paths);
    waiter.join().unwrap();
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "reap_persisted_solo_im should terminate child quickly, took {:?}",
        started.elapsed()
    );
    assert!(!crate::is_os_pid_alive(pid));
    assert!(!paths.solo_im_pid_path().exists());
}
