use super::{pick_solo_im_port, start_and_rebootstrap_solo_im_process_with_timeout};
use crate::local_im::{
    readiness::DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS, stop_active_solo_im, SoloStartFailure,
};
use crate::local_node::ActiveBundlePaths;
use serde_json::json;
use std::fs;
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::watch;

#[test]
fn port_probe_rejects_overlapping_wildcard_and_loopback_listeners() {
    let skip: Vec<_> = (18011..=18099).collect();
    for (address, lan) in [
        ("0.0.0.0", false),
        ("127.0.0.1", true),
        ("127.0.0.1", false),
    ] {
        let occupied = TcpListener::bind((address, 0)).unwrap();
        let port = occupied.local_addr().unwrap().port();
        assert_ne!(
            pick_solo_im_port(port, &skip, lan).unwrap(),
            port,
            "{address}, lan={lan}"
        );
    }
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

    // The previous launch used the same port. A healthy listener that has not
    // announced this launch must not receive any bootstrap request.
    fs::write(
        paths.solo_im_log_path(),
        format!("IM listening on {free_port}\n"),
    )
    .unwrap();
    let probe = tmp.path().join("unrelated-listener");
    fs::write(
        &im_entry,
        format!(
            r#"
const fs = require('node:fs');
const marker = {marker:?};
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const srv = require('node:http').createServer((req, res) => {{
  fs.appendFileSync(marker, req.url);
  res.writeHead(req.url === '/health' ? 200 : 403);
  res.end();
}});
srv.listen(port, '127.0.0.1', () => fs.writeFileSync(marker, 'bound'));
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
"#,
            marker = probe.to_string_lossy(),
        ),
    )
    .unwrap();
    let result = start_and_rebootstrap_solo_im_process_with_timeout(
        &host.state,
        &bundle,
        None,
        Duration::from_secs(2),
    )
    .await;
    assert!(matches!(result, Err(SoloStartFailure::Error(msg)) if msg.contains("超时")));
    assert_eq!(fs::read_to_string(probe).unwrap(), "bound");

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
  srv.listen(port, args[args.indexOf('--host') + 1], () => console.log('IM listening on ' + port));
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

    // An address-in-use exit after the preflight must retry with a different port.
    let retry_port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    host.state.host_config.write().unwrap().solo_im_port = retry_port;
    let success = fs::read_to_string(&im_entry).unwrap();
    fs::write(&im_entry, format!(
        "if (Number(process.argv[process.argv.indexOf('--port') + 1]) === {retry_port}) {{ console.error('EADDRINUSE'); process.exit(1); }}\n{success}"
    )).unwrap();
    let (session, preferred) = start_and_rebootstrap_solo_im_process_with_timeout(
        &host.state,
        &bundle,
        None,
        Duration::from_secs(8),
    )
    .await
    .unwrap();
    assert_eq!(session["user"]["id"], json!("u1"));
    assert_eq!(preferred, retry_port);
    assert_ne!(
        host.state.host_config.read().unwrap().solo_im_port,
        retry_port
    );
    stop_active_solo_im(&host.state).await;

    // An exact listener can claim loopback after preflight and the
    // managed IM can still successfully listen on all interfaces.
    #[cfg(any(target_os = "macos", windows))]
    {
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        {
            let mut cfg = host.state.host_config.write().unwrap();
            cfg.solo_lan_enabled = true;
            cfg.solo_im_port = port;
        }
        let trace = tmp.path().join("shadowed-lan");
        fs::write(
            &im_entry,
            format!(
                r#"
if (Number(process.argv[process.argv.indexOf('--port') + 1]) === {port}) {{
  const http = require('node:http'), fs = require('node:fs');
  const trace = {path:?};
  const shadow = http.createServer((req, res) => {{
    fs.appendFileSync(trace, req.url);
    res.writeHead(200);
    res.end();
  }});
  shadow.listen({port}, '127.0.0.1', () => {{
    http.createServer().listen({port}, '0.0.0.0', () => {{
      fs.writeFileSync(trace, 'both bound');
      console.log('IM listening on {port}');
    }});
  }});
  process.stdin.resume();
  process.stdin.on('end', () => process.exit(0));
}} else {{
  {success}
}}
"#,
                path = trace.to_string_lossy()
            ),
        )
        .unwrap();
        let (session, _) = start_and_rebootstrap_solo_im_process_with_timeout(
            &host.state,
            &bundle,
            None,
            Duration::from_secs(8),
        )
        .await
        .unwrap();
        assert_eq!(session["user"]["id"], json!("u1"));
        assert_ne!(host.state.host_config.read().unwrap().solo_im_port, port);
        assert_eq!(fs::read_to_string(trace).unwrap(), "both bound");
        stop_active_solo_im(&host.state).await;
    }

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
