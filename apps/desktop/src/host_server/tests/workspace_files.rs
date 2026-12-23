use super::*;

#[tokio::test]
async fn workspace_file_endpoints_enforce_fail_closed_auth_and_html_ticket_security() {
    use tempfile::tempdir;

    std::env::set_var("CREWDEN_SUPPRESS_OS_OPEN", "1");

    // Bind and immediately drop a loopback port so upstream IM is guaranteed unreachable (offline).
    let dead_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let im_origin = format!("http://127.0.0.1:{}", dead_listener.local_addr().unwrap().port());
    drop(dead_listener);

    let tmp = tempdir().unwrap();
    let ws_root = tmp.path().join("ws");
    fs::create_dir_all(&ws_root).unwrap();
    let html_file = ws_root.join("report.html");
    fs::write(
        &html_file,
        "<html><body><a href=\"https://example.com\">Docs</a></body></html>",
    )
    .unwrap();
    let script_file = ws_root.join("deploy.sh");
    fs::write(&script_file, "#!/bin/sh\necho hi\n").unwrap();
    let outside_file = tmp.path().join("secret.txt");
    fs::write(&outside_file, "outside-secret").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside_file, ws_root.join("escape.txt")).unwrap();

    let fake_repo = tmp.path().join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head></head><body>offline-ws</body></html>",
    )
    .unwrap();
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    let mock_cli = format!(
        r#"const fs = require('node:fs');
const path = require('node:path');
const wsRoot = fs.realpathSync({ws_root:?});
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {{
  const args = process.argv.slice(2);
  const sub = args[1];
  const ownerIdx = args.indexOf('--owner-id');
  const ownerId = ownerIdx >= 0 ? (args[ownerIdx + 1] || '') : '';
  const input = JSON.parse(raw || '{{}}');
  if (sub === 'inspect') {{
    if (ownerId !== 'owner-art-1') {{
      process.stdout.write(JSON.stringify({{
        ok: true, status: 200, data: {{ ownership: 'foreign_owner', node_name: 'MacBook' }}
      }}) + '\n');
      return;
    }}
    process.stdout.write(JSON.stringify({{
      ok: true, status: 200, data: {{
        ownership: 'managed_online', node_name: 'MacBook', owner_id: 'owner-art-1',
        agents: [{{ agent_id: 'a1', display_name: 'Planner', workspace_root: wsRoot }}]
      }}
    }}) + '\n');
    return;
  }}
  if (sub === 'resolve-workspace') {{
    if (ownerId !== 'owner-art-1') {{
      process.stdout.write(JSON.stringify({{
        ok: false, status: 403, error_code: 'foreign_owner', message: 'Local node belongs to another account'
      }}) + '\n');
      process.exit(2);
    }}
    if (input.agent_id !== 'a1') {{
      process.stdout.write(JSON.stringify({{
        ok: false, status: 404, error_code: 'agent_not_found', message: 'Unknown local agent'
      }}) + '\n');
      process.exit(2);
    }}
    let candidate = String(input.target_path || '');
    if (candidate.startsWith('file://')) candidate = new URL(candidate).pathname;
    const joined = path.isAbsolute(candidate) ? candidate : path.resolve(wsRoot, candidate);
    if (!fs.existsSync(joined)) {{
      process.stdout.write(JSON.stringify({{
        ok: false, status: 404, error_code: 'path_not_found', message: 'Target file no longer exists on this computer'
      }}) + '\n');
      process.exit(2);
    }}
    const real = fs.realpathSync(joined);
    if (real !== wsRoot && !real.startsWith(wsRoot + path.sep)) {{
      process.stdout.write(JSON.stringify({{
        ok: false, status: 403, error_code: 'outside_workspace', message: 'Target path is outside the Agent workspace'
      }}) + '\n');
      process.exit(2);
    }}
    if (input.mode === 'open' && /\.(sh|cmd|exe|app)$/i.test(real)) {{
      process.stdout.write(JSON.stringify({{
        ok: false, status: 403, error_code: 'executable_open_blocked', message: 'Executable scripts can only be revealed'
      }}) + '\n');
      process.exit(2);
    }}
    process.stdout.write(JSON.stringify({{
      ok: true, status: 200, data: {{
        ok: true, resolved_path: real, workspace_root: wsRoot, is_directory: fs.statSync(real).isDirectory()
      }}
    }}) + '\n');
    return;
  }}
  process.exit(1);
}});
"#
    );
    fs::write(fake_repo.join("apps/node/lib/cli.js"), mock_cli).unwrap();

    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        im_origin: Some(im_origin.clone()),
        dev_repo_root: Some(fake_repo.clone()),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server(
        paths.clone(),
        Some(&im_origin),
        Some(fake_repo),
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let client = reqwest::Client::new();
    let cap_cookie = format!("{CAP_COOKIE_NAME}={}", host.state.cap_token);

    // 1. Missing capability cookie -> 403; logged-out (no local session) -> 401 across inspect, meta, read, open.
    let no_cap = desktop_http::WORKSPACE_FILE_META
        .request(&client, &host_origin, &json!({ "agent_id": "a1", "path": "report.html" }))
        .send()
        .await
        .unwrap();
    assert_eq!(no_cap.status(), reqwest::StatusCode::FORBIDDEN);

    let inspect_401 = client
        .get(format!("{host_origin}/desktop/v1/local-node/inspect"))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(inspect_401.status(), reqwest::StatusCode::UNAUTHORIZED);

    let meta_401 = desktop_http::WORKSPACE_FILE_META
        .request(&client, &host_origin, &json!({ "agent_id": "a1", "path": "report.html" }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(meta_401.status(), reqwest::StatusCode::UNAUTHORIZED);

    let open_401 = client
        .post(format!("{host_origin}/desktop/v1/workspace/open"))
        .header("Cookie", &cap_cookie)
        .json(&json!({ "agent_id": "a1", "path": "report.html", "action": "open" }))
        .send()
        .await
        .unwrap();
    assert_eq!(open_401.status(), reqwest::StatusCode::UNAUTHORIZED);

    // 2. Inactive membership in stored session -> 403 fail-closed.
    let storage_key = host.state.host_config.read().unwrap().storage_key();
    let make_session = |user_id: &str, owner_id: &str, username: &str, status: &str| {
        json!({
            "access_token": format!("acc-{user_id}-{status}"),
            "refresh_token": format!("ref-{user_id}-{status}"),
            "user": {
                "id": user_id,
                "owner_id": owner_id,
                "username": username,
                "display_name": username,
                "locale": "zh-CN",
                "default_entry_node_id": null,
                "owned_node_ids": [],
                "created_at": "2026-12-10T00:00:00Z",
                "membership_status": status,
                "team_role": "owner",
                "is_company_admin": true
            }
        })
    };
    let _ = persist_auth_session_from_im(
        &host.state,
        &storage_key,
        &make_session("u-art-1", "owner-art-1", "alice", "suspended"),
        None,
    )
    .unwrap();
    let inactive_meta = desktop_http::WORKSPACE_FILE_META
        .request(&client, &host_origin, &json!({ "agent_id": "a1", "path": "report.html" }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(inactive_meta.status(), reqwest::StatusCode::FORBIDDEN);

    // 3. Active local owner session succeeds with ZERO IM round-trips (IM unreachable & no Bearer header).
    let _ = persist_auth_session_from_im(
        &host.state,
        &storage_key,
        &make_session("u-art-1", "owner-art-1", "alice", "active"),
        None,
    )
    .unwrap();

    let inspect_ok = client
        .get(format!("{host_origin}/desktop/v1/local-node/inspect"))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(inspect_ok.status(), reqwest::StatusCode::OK);
    let inspect_json: Value = inspect_ok.json().await.unwrap();
    assert_eq!(inspect_json["ownership"], "managed_online");
    assert_eq!(inspect_json["agents"][0]["agent_id"], "a1");

    let meta_ok = desktop_http::WORKSPACE_FILE_META
        .request(&client, &host_origin, &json!({ "agent_id": "a1", "path": "report.html" }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(meta_ok.status(), reqwest::StatusCode::OK);
    let meta_json: Value = meta_ok.json().await.unwrap();
    let preview_path = meta_json["html_preview_url"].as_str().expect("issued html_preview_url");

    let read_ok = desktop_http::WORKSPACE_FILE_READ
        .request(&client, &host_origin, &json!({ "agent_id": "a1", "path": "report.html" }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(read_ok.status(), reqwest::StatusCode::OK);
    assert_eq!(
        read_ok.headers().get("cache-control").and_then(|v| v.to_str().ok()),
        Some("no-store")
    );
    assert_eq!(
        read_ok.headers().get("x-content-type-options").and_then(|v| v.to_str().ok()),
        Some("nosniff")
    );
    assert!(read_ok.text().await.unwrap().contains("https://example.com"));

    // Issued HTML preview ticket serves sandboxed CSP + bridge script, and rejects unknown query params / tokens.
    let ok_html = client
        .get(format!(
            "{host_origin}{preview_path}&bridge_nonce=bn1&bridge_parent_origin={}",
            urlencoding_segment(&host_origin)
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(ok_html.status(), reqwest::StatusCode::OK);
    let csp = ok_html
        .headers()
        .get("content-security-policy")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(csp.contains("sandbox allow-scripts"));
    assert!(csp.contains("connect-src 'none'"));
    assert_eq!(
        ok_html.headers().get("x-content-type-options").and_then(|v| v.to_str().ok()),
        Some("nosniff")
    );
    assert!(ok_html.text().await.unwrap().contains("nanoHtmlPreviewBridge"));

    let bad_query = client
        .get(format!("{host_origin}{preview_path}&evil=1"))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_query.status(), reqwest::StatusCode::BAD_REQUEST);

    let bad_tok = client
        .get(format!("{host_origin}{}?preview_token=wrong", desktop_http::WORKSPACE_HTML_PREVIEW.path))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_tok.status(), reqwest::StatusCode::UNAUTHORIZED);

    // 4. Executable open blocked (403) while reveal and regular-file open succeed (200).
    let open_html = client
        .post(format!("{host_origin}/desktop/v1/workspace/open"))
        .header("Cookie", &cap_cookie)
        .json(&json!({ "agent_id": "a1", "path": "report.html", "action": "open" }))
        .send()
        .await
        .unwrap();
    assert_eq!(open_html.status(), reqwest::StatusCode::OK);

    let open_sh = client
        .post(format!("{host_origin}/desktop/v1/workspace/open"))
        .header("Cookie", &cap_cookie)
        .json(&json!({ "agent_id": "a1", "path": "deploy.sh", "action": "open" }))
        .send()
        .await
        .unwrap();
    assert_eq!(open_sh.status(), reqwest::StatusCode::FORBIDDEN);
    let open_sh_body: Value = open_sh.json().await.unwrap();
    assert_eq!(open_sh_body["code"], "executable_open_blocked");

    let reveal_sh = client
        .post(format!("{host_origin}/desktop/v1/workspace/open"))
        .header("Cookie", &cap_cookie)
        .json(&json!({ "agent_id": "a1", "path": "deploy.sh", "action": "reveal" }))
        .send()
        .await
        .unwrap();
    assert_eq!(reveal_sh.status(), reqwest::StatusCode::OK);

    // 5. Path traversal and symlink escape outside workspace_root are rejected with 403.
    let traversal = desktop_http::WORKSPACE_FILE_READ
        .request(&client, &host_origin, &json!({ "agent_id": "a1", "path": "../secret.txt" }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(traversal.status(), reqwest::StatusCode::FORBIDDEN);

    #[cfg(unix)]
    {
        let symlink_escape = desktop_http::WORKSPACE_FILE_READ
            .request(&client, &host_origin, &json!({ "agent_id": "a1", "path": "escape.txt" }))
            .header("Cookie", &cap_cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(symlink_escape.status(), reqwest::StatusCode::FORBIDDEN);
    }

    // 6. Foreign account signed in on this computer is rejected with 403 foreign_owner.
    let _ = persist_auth_session_from_im(
        &host.state,
        &storage_key,
        &make_session("u-other", "owner-other", "bob", "active"),
        None,
    )
    .unwrap();
    let foreign_meta = desktop_http::WORKSPACE_FILE_META
        .request(&client, &host_origin, &json!({ "agent_id": "a1", "path": "report.html" }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(foreign_meta.status(), reqwest::StatusCode::FORBIDDEN);
    let foreign_body: Value = foreign_meta.json().await.unwrap();
    assert_eq!(foreign_body["code"], "foreign_owner");

    // Principal switch bumped context_epoch, immediately invalidating previously issued HTML ticket.
    let stale_html = client
        .get(format!("{host_origin}{preview_path}"))
        .send()
        .await
        .unwrap();
    assert_eq!(stale_html.status(), reqwest::StatusCode::UNAUTHORIZED);

    // 7. Logout clears local session and revokes workspace access immediately (401).
    assert!(clear_auth_session_for_origin(&host.state, &storage_key, None));
    let post_logout = desktop_http::WORKSPACE_FILE_META
        .request(&client, &host_origin, &json!({ "agent_id": "a1", "path": "report.html" }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(post_logout.status(), reqwest::StatusCode::UNAUTHORIZED);
}
