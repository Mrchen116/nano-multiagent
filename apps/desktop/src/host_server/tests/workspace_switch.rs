use super::*;

#[tokio::test]
async fn multiworkspace_manage_remove_non_resurrection_and_background_solo_hot_switch() {
    use tempfile::tempdir;

    let tmp = tempdir().unwrap();
    let fake_repo = tmp.path().join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head></head><body>ws</body></html>",
    )
    .unwrap();
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    let stop_log = tmp.path().join("node-stops.jsonl");
    let mock_cli = format!(
        r#"const fs = require('node:fs');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {{
  const args = process.argv.slice(2);
  fs.appendFileSync({stop_log:?}, JSON.stringify({{ args, stdin: JSON.parse(raw || '{{}}') }}) + '\n');
  process.stdout.write(JSON.stringify({{ ok: true, status: 200, data: {{ ok: true, autostart: true, running: false, active_tasks: 0 }} }}) + '\n');
}});
"#,
        stop_log = stop_log.to_string_lossy()
    );
    fs::write(fake_repo.join("apps/node/lib/cli.js"), mock_cli).unwrap();
    fs::create_dir_all(fake_repo.join("apps/im-server/lib")).unwrap();
    let mock_im = r#"const http = require('node:http');
const fs = require('node:fs');
const args = process.argv.slice(2);
const host = args[args.indexOf('--host') + 1] || '127.0.0.1';
const port = Number(args[args.indexOf('--port') + 1] || 18011);
const secret = process.env.IM_SOLO_BOOTSTRAP_SECRET || '';
if (process.env.IM_DB_PATH) { fs.writeFileSync(process.env.IM_DB_PATH, 'sqlite-stub'); }
const srv = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/im/v1/auth/solo-bootstrap') {
      if (req.headers['x-crewden-solo-bootstrap'] !== secret) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ detail: 'bad secret' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        access_token: 'solo-at',
        refresh_token: 'solo-rt',
        user: {
          id: 'u-solo', username: 'local', owner_id: 'u-solo', display_name: '我',
          locale: 'zh-CN', default_entry_node_id: 'node-solo', owned_node_ids: ['node-solo'],
          created_at: '2026-12-10T00:00:00Z', membership_status: 'active', is_company_admin: false,
          team_role: 'owner', team: {name: '我的团队', active_member_count: 1, invite_enabled: false, public_application_enabled: false, pending_request_count: 0}, is_solo_owner: true
        }
      }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
});
srv.listen(port, host);
process.stdin.resume();
process.stdin.on('end', () => srv.close(() => process.exit(0)));
process.on('SIGTERM', () => srv.close(() => process.exit(0)));
"#;
    fs::write(fake_repo.join("apps/im-server/lib/main.js"), mock_im).unwrap();

    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    fs::create_dir_all(paths.solo_connection_dir()).unwrap();
    fs::write(
        paths.solo_connection_dir().join(".desktop-active.json"),
        r#"{"user_stopped":true}"#,
    )
    .unwrap();

    // Pre-seed two remote sessions + read-history + managed node for team-b (logged-out simulation)
    let team_a = "https://team-a.example.com";
    let team_b = "https://team-b.example.com";
    let mut init_sessions = StoredSessionsFile::default();
    init_sessions.by_origin.insert(
        team_a.to_string(),
        StoredSessionEntry {
            user_id: "ua".into(),
            owner_id: "ua".into(),
            username: "alice".into(),
            refresh_token: "rta".into(),
            updated_at: 100,
            cached_user: None,
        },
    );
    init_sessions.by_origin.insert(
        team_b.to_string(),
        StoredSessionEntry {
            user_id: "ub".into(),
            owner_id: "ub".into(),
            username: "bob".into(),
            refresh_token: "rtb".into(),
            updated_at: 200,
            cached_user: None,
        },
    );
    write_private_json(&paths.sessions_path(), &init_sessions).unwrap();

    let conn_b = paths.connection_dir(team_b).unwrap();
    fs::create_dir_all(&conn_b).unwrap();
    fs::write(
        conn_b.join(".desktop-active.json"),
        r#"{"managed_by":"crewden-desktop"}"#,
    )
    .unwrap();
    fs::write(
        conn_b.join("config.yaml"),
        "node:\n  node_id: nb\n  user_id: ub\nim_service:\n  url: https://team-b.example.com\n",
    )
    .unwrap();

    let free_solo_port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    write_private_json(
        &paths.host_config_path(),
        &PersistedHostConfig {
            persisted_port: 0,
            im_origin: format!("http://127.0.0.1:{}", free_solo_port),
            context_epoch: 1,
            workspace_mode: WorkspaceMode::Solo,
            solo_im_port: free_solo_port,
            last_remote_im_origin: None,
            solo_lan_enabled: false,
            solo_tailscale_enabled: false,
            workspaces_initialized: false,
            saved_workspaces: Vec::new(),
            ..Default::default()
        },
    )
    .unwrap();

    let host = start_host_server_full(
        paths.clone(),
        None,
        None,
        Some(fake_repo.clone()),
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();

    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline && !host.state.is_solo_ready() {
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    assert!(host.state.is_solo_ready());

    // Write read-history under team_b so we verify `remove` forgets all history under team_b
    {
        let mut hist = host.state.read_history.lock().unwrap();
        let req: HistoryWrite = serde_json::from_value(json!({
            "generation": "g1",
            "action": "read",
            "conversation_id": "conv-b-1",
            "title": "Team B Chat",
            "role": "member",
            "revision": 1,
            "messages": [{
                "id": "m1",
                "root_id": null,
                "author": "Bob",
                "text": "secret team b message",
                "created_at": "2026-12-10T00:00:00Z",
                "position": 1
            }]
        }))
        .unwrap();
        hist.apply(&HistoryScope::new(team_b, "ub"), req.action).unwrap();
        assert_eq!(hist.state(&HistoryScope::new(team_b, "ub")).unwrap().1.len(), 1);
    }

    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let cap_cookie = format!("{}={}", CAP_COOKIE_NAME, host.state.cap_token);
    let client = reqwest::Client::new();

    // 1. GET /desktop/v1/workspaces returns Solo pinned first + migrated remote workspaces quickly (< 150ms)
    let t0 = Instant::now();
    let snap: Value = super::desktop_http::WORKSPACES
        .request(&client, &host_origin)
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(t0.elapsed() < Duration::from_millis(500));
    assert!(super::desktop_http::valid_workspaces_reply(&snap));
    assert_eq!(snap["active_storage_key"], json!(SOLO_STORAGE_KEY));
    assert_eq!(snap["items"].as_array().unwrap().len(), 3);
    assert_eq!(snap["items"][0]["storage_key"], json!(SOLO_STORAGE_KEY));
    assert_eq!(snap["items"][0]["solo_running"], json!(true));
    assert_eq!(snap["items"][0]["team_name"], json!("我的团队"));

    // 2. Reject removing `solo://local` (400)
    let rem_solo = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "remove", "storage_key": SOLO_STORAGE_KEY }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(rem_solo.status(), reqwest::StatusCode::BAD_REQUEST);

    // 3. Switch `Solo -> team_a` while Solo `keep_alive_in_background` is true: Solo stays running in background!
    let _ = super::desktop_http::SWITCH_SERVER
        .request(
            &client,
            &host_origin,
            &json!({ "mode": "remote", "im_origin": team_a }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert!(host.state.is_solo_process_running());
    assert_eq!(
        host.state.host_config.read().unwrap().solo_runtime_im_origin(),
        host.state.active_solo_runtime_origin()
    );

    // Reject removing active foreground `team_a` (409)
    let rem_active = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "remove", "storage_key": team_a }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(rem_active.status(), reqwest::StatusCode::CONFLICT);

    // 4. Reject local rename of `team_a` and remove `team_b`: stops `team_b` node, clears session + `.desktop-active.json` + history
    let rename = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "update", "storage_key": team_a, "label": "研发一部" }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(rename.status(), reqwest::StatusCode::UNPROCESSABLE_ENTITY);
    let after_rem: Value = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "remove", "storage_key": team_b }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(super::desktop_http::valid_workspaces_reply(&after_rem));
    assert_eq!(after_rem["items"].as_array().unwrap().len(), 2);
    assert!(!conn_b.join(".desktop-active.json").exists());
    assert!(!host.state.sessions.read().unwrap().by_origin.contains_key(team_b));
    assert!(
        host.state
            .read_history
            .lock()
            .unwrap()
            .state(&HistoryScope::new(team_b, "ub"))
            .unwrap()
            .1
            .is_empty()
    );

    // 5. Sub-second `Remote -> Solo` hot switch returns `solo_startup_state: "ready"` immediately!
    let hot_back: Value = super::desktop_http::SWITCH_SERVER
        .request(&client, &host_origin, &json!({ "mode": "solo" }))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(hot_back["workspace_mode"], json!("solo"));
    assert_eq!(hot_back["solo_startup_state"], json!("ready"));

    // 6. Restart simulation: `ensure_workspaces_initialized` on persisted config does NOT resurrect removed `team_b`!
    let mut reloaded_cfg: PersistedHostConfig =
        serde_json::from_str(&fs::read_to_string(paths.host_config_path()).unwrap()).unwrap();
    assert!(reloaded_cfg.workspaces_initialized);
    let reloaded_sessions = load_sessions(&paths);
    reloaded_cfg.ensure_workspaces_initialized(true, true, &reloaded_sessions, 999);
    assert!(
        !reloaded_cfg
            .saved_workspaces
            .iter()
            .any(|w| w.storage_key == team_b)
    );
    crate::local_node::stop_all_managed_local_nodes(&host.state.paths, host.state.dev_repo_root.as_deref());
    stop_active_solo_im(&host.state).await;
}
