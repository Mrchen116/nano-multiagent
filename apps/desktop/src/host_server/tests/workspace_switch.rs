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
srv.listen(port, host, () => console.log('IM listening on ' + port));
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
    let stopped: Value = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "update", "storage_key": team_b, "keep_alive_in_background": false }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send().await.unwrap().json().await.unwrap();
    let background = stopped["items"].as_array().unwrap().iter()
        .find(|item| item["storage_key"] == team_b).unwrap();
    assert_eq!(background["node_state"], "stopped");
    assert_eq!(background["node_online"], false);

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

#[tokio::test]
async fn workspace_manage_handles_stop_failure_foreign_owner_config_mismatch_and_force_remove() {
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
    let mode_path = tmp.path().join("stop-mode.json");
    let stop_log = tmp.path().join("stop-calls.jsonl");
    fs::write(
        &mode_path,
        json!({ "ok": true, "status": 200, "data": { "ok": true, "autostart": true, "running": false, "active_tasks": 0 } }).to_string(),
    )
    .unwrap();
    let mock_cli = format!(
        r#"const fs = require('node:fs');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {{
  const args = process.argv.slice(2);
  fs.appendFileSync({stop_log:?}, JSON.stringify({{ args, stdin: JSON.parse(raw || '{{}}') }}) + '\n');
  const reply = JSON.parse(fs.readFileSync({mode_path:?}, 'utf8'));
  process.stdout.write(JSON.stringify(reply) + '\n');
  if (!reply.ok) process.exit(2);
}});
"#,
        stop_log = stop_log.to_string_lossy(),
        mode_path = mode_path.to_string_lossy(),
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
srv.listen(port, host, () => console.log('IM listening on ' + port));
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
        r#"{"managed_by":"crewden-desktop","user_stopped":true}"#,
    )
    .unwrap();

    let team_a = "https://team-active.example.com";
    let team_b = "https://team-foreign.example.com";
    let team_c = "https://team-external.example.com";
    let team_d = "https://team-stuck.example.com";

    let mut sessions = StoredSessionsFile::default();
    for (idx, (origin, uid)) in [
        (team_a, "ua"),
        (team_b, "ub-current"),
        (team_c, "uc"),
        (team_d, "ud"),
    ]
    .into_iter()
    .enumerate()
    {
        sessions.by_origin.insert(
            origin.to_string(),
            StoredSessionEntry {
                user_id: uid.into(),
                owner_id: uid.into(),
                username: format!("user{idx}"),
                refresh_token: format!("rt{idx}"),
                updated_at: 100 + idx as u64,
                cached_user: None,
            },
        );
        let conn = paths.connection_dir(origin).unwrap();
        fs::create_dir_all(&conn).unwrap();
        fs::write(
            conn.join(".desktop-active.json"),
            r#"{"managed_by":"crewden-desktop"}"#,
        )
        .unwrap();
        fs::write(
            conn.join("config.yaml"),
            format!("node:\n  node_id: n{idx}\n  user_id: disk-owner-{idx}\nim_service:\n  url: {origin}\n"),
        )
        .unwrap();
    }
    write_private_json(&paths.sessions_path(), &sessions).unwrap();

    let free_solo_port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    write_private_json(
        &paths.host_config_path(),
        &PersistedHostConfig {
            persisted_port: 0,
            im_origin: team_a.to_string(),
            context_epoch: 1,
            workspace_mode: WorkspaceMode::Remote,
            solo_im_port: free_solo_port,
            last_remote_im_origin: Some(team_a.to_string()),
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
    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let cap_cookie = format!("{}={}", CAP_COOKIE_NAME, host.state.cap_token);
    let client = reqwest::Client::new();

    // 1. Turning off keep-alive on foreign_owner returns 403, rolls back keep_alive_in_background=true, keeps .desktop-active.json.
    fs::write(
        &mode_path,
        json!({ "ok": false, "status": 403, "error_code": "foreign_owner", "message": "owned by another account" }).to_string(),
    )
    .unwrap();
    let res_foreign_update = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "update", "storage_key": team_b, "keep_alive_in_background": false }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(res_foreign_update.status(), reqwest::StatusCode::FORBIDDEN);
    let body_foreign_update: Value = res_foreign_update.json().await.unwrap();
    assert_eq!(body_foreign_update["code"], json!("foreign_owner"));
    assert!(paths.desktop_active_path(team_b).unwrap().is_file());
    let persisted: PersistedHostConfig =
        serde_json::from_str(&fs::read_to_string(paths.host_config_path()).unwrap()).unwrap();
    assert!(persisted
        .saved_workspaces
        .iter()
        .find(|w| w.storage_key == team_b)
        .unwrap()
        .keep_alive_in_background);

    // 2. Turning off keep-alive on gateway_config_mismatch returns 409 and rolls back.
    fs::write(
        &mode_path,
        json!({ "ok": false, "status": 409, "error_code": "gateway_config_mismatch", "message": "external node" }).to_string(),
    )
    .unwrap();
    let res_mismatch_update = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "update", "storage_key": team_c, "keep_alive_in_background": false }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(res_mismatch_update.status(), reqwest::StatusCode::CONFLICT);
    let body_mismatch_update: Value = res_mismatch_update.json().await.unwrap();
    assert_eq!(body_mismatch_update["code"], json!("gateway_config_mismatch"));
    assert!(paths.desktop_active_path(team_c).unwrap().is_file());

    // 3. Turning off keep-alive on remote when CLI returns custom error_code still normalizes to `node_stop_failed`.
    fs::write(
        &mode_path,
        json!({ "ok": false, "status": 500, "error_code": "stop_failed", "message": "Gateway process did not stop" }).to_string(),
    )
    .unwrap();
    let res_remote_fail = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "update", "storage_key": team_d, "keep_alive_in_background": false }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(res_remote_fail.status(), reqwest::StatusCode::INTERNAL_SERVER_ERROR);
    let body_remote_fail: Value = res_remote_fail.json().await.unwrap();
    assert_eq!(body_remote_fail["code"], json!("node_stop_failed"));

    // 3b. Turning off keep-alive on Solo when stop returns running=true returns 500 and rolls back Solo keep_alive.
    fs::write(
        &mode_path,
        json!({ "ok": true, "status": 200, "data": { "ok": true, "autostart": true, "running": true, "active_tasks": 0 } }).to_string(),
    )
    .unwrap();
    let res_solo_update = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "update", "storage_key": SOLO_STORAGE_KEY, "keep_alive_in_background": false }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(res_solo_update.status(), reqwest::StatusCode::INTERNAL_SERVER_ERROR);
    let body_solo_update: Value = res_solo_update.json().await.unwrap();
    assert_eq!(body_solo_update["code"], json!("node_stop_failed"));
    assert!(host
        .state
        .host_config
        .read()
        .unwrap()
        .saved_workspaces
        .iter()
        .find(|w| w.storage_key == SOLO_STORAGE_KEY)
        .unwrap()
        .keep_alive_in_background);

    // 4. Removing team_b on foreign_owner succeeds (200), preserves .desktop-active.json, returns notice.
    fs::write(
        &mode_path,
        json!({ "ok": false, "status": 403, "error_code": "foreign_owner", "message": "owned by another account" }).to_string(),
    )
    .unwrap();
    let res_rem_foreign = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "remove", "storage_key": team_b }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(res_rem_foreign.status(), reqwest::StatusCode::OK);
    let snap_foreign: Value = res_rem_foreign.json().await.unwrap();
    assert!(super::desktop_http::valid_workspaces_reply(&snap_foreign));
    assert!(snap_foreign["notice"]
        .as_str()
        .unwrap()
        .contains("其他账号"));
    assert!(paths.desktop_active_path(team_b).unwrap().is_file());
    assert!(!host.state.sessions.read().unwrap().by_origin.contains_key(team_b));

    // 5. Removing team_c on gateway_config_mismatch succeeds (200), preserves .desktop-active.json, returns notice.
    fs::write(
        &mode_path,
        json!({ "ok": false, "status": 409, "error_code": "gateway_config_mismatch", "message": "external node" }).to_string(),
    )
    .unwrap();
    let res_rem_mismatch = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "remove", "storage_key": team_c }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(res_rem_mismatch.status(), reqwest::StatusCode::OK);
    let snap_mismatch: Value = res_rem_mismatch.json().await.unwrap();
    assert!(super::desktop_http::valid_workspaces_reply(&snap_mismatch));
    assert!(snap_mismatch["notice"]
        .as_str()
        .unwrap()
        .contains("外部节点"));
    assert!(paths.desktop_active_path(team_c).unwrap().is_file());

    // 6. Removing team_d when stop fails returns 409 workspace_node_stop_failed, rolls back keep_alive, keeps workspace & .desktop-active.json.
    fs::write(
        &mode_path,
        json!({ "ok": false, "status": 500, "error_code": "stop_failed", "message": "Gateway process did not stop" }).to_string(),
    )
    .unwrap();
    let res_rem_fail = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "remove", "storage_key": team_d }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(res_rem_fail.status(), reqwest::StatusCode::CONFLICT);
    let body_rem_fail: Value = res_rem_fail.json().await.unwrap();
    assert_eq!(body_rem_fail["code"], json!("workspace_node_stop_failed"));
    assert!(paths.desktop_active_path(team_d).unwrap().is_file());
    assert!(host
        .state
        .host_config
        .read()
        .unwrap()
        .saved_workspaces
        .iter()
        .find(|w| w.storage_key == team_d)
        .unwrap()
        .keep_alive_in_background);

    // 7. Force removing team_d (force: true) skips CLI stop, removes workspace/session, preserves .desktop-active.json, returns notice.
    let stop_calls_before_force = fs::read_to_string(&stop_log).unwrap().lines().count();
    let res_rem_force = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({ "action": "remove", "storage_key": team_d, "force": true }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(res_rem_force.status(), reqwest::StatusCode::OK);
    let snap_force: Value = res_rem_force.json().await.unwrap();
    assert!(super::desktop_http::valid_workspaces_reply(&snap_force));
    assert!(snap_force["notice"]
        .as_str()
        .unwrap()
        .contains("残留的后台节点进程未被关闭"));
    assert!(paths.desktop_active_path(team_d).unwrap().is_file());
    assert!(!host.state.sessions.read().unwrap().by_origin.contains_key(team_d));
    assert_eq!(
        fs::read_to_string(&stop_log).unwrap().lines().count(),
        stop_calls_before_force
    );

    stop_active_solo_im(&host.state).await;
}
