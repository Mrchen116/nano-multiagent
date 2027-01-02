use super::*;

pub(super) fn install(root: &Path, ts_state_path: &Path, ts_args_log: &Path, spawns_log: &Path, policies_log: &Path) -> (PathBuf, PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    // Resolve a working `node` binary on PATH for the stub `im-server` and mock `tailscale` CLI.
    let node_out = std::process::Command::new("/usr/bin/env")
        .args(["which", "node"])
        .output()
        .expect("locate node");
    assert!(node_out.status.success(), "node must be on PATH for test");
    let node_bin_str = String::from_utf8_lossy(&node_out.stdout).trim().to_string();

    // Create mock `tailscale` executable backed by `ts-state.json`.
    fs::write(
        &ts_state_path,
        serde_json::to_vec(&json!({
            "backend_state": "Running",
            "dns_name": "macbook.tail99.ts.net.",
            "serve": {}
        }))
        .unwrap(),
    )
    .unwrap();

    let mock_ts_path = root.join("mock-tailscale");
    let mock_ts_script = format!(
        r#"#!{node_bin}
const fs = require('node:fs');
const statePath = {state_path:?};
const logPath = {log_path:?};
const args = process.argv.slice(2);
fs.appendFileSync(logPath, JSON.stringify(args) + '\n');
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));

if (args[0] === 'status' && args[1] === '--json') {{
  process.stdout.write(JSON.stringify({{
    BackendState: state.backend_state,
    Self: {{ DNSName: state.dns_name }}
  }}));
  process.exit(0);
}}
if (args[0] === 'serve' && args[1] === 'status' && args[2] === '--json') {{
  process.stdout.write(JSON.stringify(state.serve || {{}}));
  process.exit(0);
}}
if (args[0] === 'serve' && args.includes('--bg') && args.includes('--https=443')) {{
  const target = args[args.length - 1];
  const host = (state.dns_name || 'host.ts.net').replace(/\.$/, '');
  state.serve = {{
    TCP: {{ '443': {{ HTTPS: true }} }},
    Web: {{ [`${{host}}:443`]: {{ Handlers: {{ '/': {{ Proxy: target }} }} }} }}
  }};
  fs.writeFileSync(statePath, JSON.stringify(state));
  process.exit(0);
}}
if (args[0] === 'serve' && args.includes('--https=443') && args.includes('off')) {{
  if (state.fail_off) {{
    process.stderr.write('mock tailscale serve off failed');
    process.exit(1);
  }}
  state.serve = {{}};
  fs.writeFileSync(statePath, JSON.stringify(state));
  process.exit(0);
}}
process.exit(1);
"#,
        node_bin = node_bin_str,
        state_path = ts_state_path.to_string_lossy(),
        log_path = ts_args_log.to_string_lossy(),
    );
    fs::write(&mock_ts_path, mock_ts_script).unwrap();
    fs::set_permissions(&mock_ts_path, fs::Permissions::from_mode(0o755)).unwrap();

    // Create fake_repo with a real lightweight HTTP `apps/im-server/lib/main.js`.
    let fake_repo = root.join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head></head><body>solo-net</body></html>",
    )
    .unwrap();
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    fs::write(
        fake_repo.join("apps/node/lib/cli.js"),
        r#"process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write(JSON.stringify({ ok: true, status: 200, data: { ok: true, autostart: true, running: false, active_tasks: 0 } }) + '\n'); });"#,
    )
    .unwrap();
    fs::create_dir_all(fake_repo.join("apps/im-server/lib")).unwrap();
    let mock_im_main = format!(
        r#"const http = require('node:http');
const fs = require('node:fs');
const args = process.argv.slice(2);
const hostIdx = args.indexOf('--host');
const portIdx = args.indexOf('--port');
const host = hostIdx >= 0 ? args[hostIdx + 1] : '127.0.0.1';
const port = portIdx >= 0 ? Number(args[portIdx + 1]) : 18011;
const secret = process.env.IM_SOLO_BOOTSTRAP_SECRET || '';
fs.appendFileSync({spawns_log:?}, JSON.stringify({{
  host,
  port,
  allow_lan: process.env.IM_SOLO_ALLOW_LAN || null
}}) + '\n');

const srv = http.createServer((req, res) => {{
  let body = '';
  req.on('data', chunk => {{ body += chunk; }});
  req.on('end', () => {{
    if (req.method === 'GET' && req.url === '/health') {{
      res.writeHead(200, {{ 'content-type': 'application/json' }});
      res.end(JSON.stringify({{ ok: true }}));
      return;
    }}
    if (req.method === 'POST' && req.url === '/im/v1/auth/solo-bootstrap') {{
      if (req.headers['x-crewden-solo-bootstrap'] !== secret) {{
        res.writeHead(403, {{ 'content-type': 'application/json' }});
        res.end(JSON.stringify({{ detail: 'bad secret' }}));
        return;
      }}
      res.writeHead(200, {{ 'content-type': 'application/json' }});
      res.end(JSON.stringify({{
        access_token: 'solo-at-' + port,
        refresh_token: 'solo-rt-' + port,
        user: {{
          id: 'u-solo-1',
          username: 'local',
          owner_id: 'u-solo-1',
          display_name: '我',
          locale: 'zh-CN',
          default_entry_node_id: 'computer-primary-host',
          owned_node_ids: ['computer-primary-host'],
          created_at: '2026-12-10T00:00:00Z',
          membership_status: 'active', team_role: 'owner',
          is_company_admin: false,
          personal_space_enabled: true,
          is_solo_owner: true
        }}
      }}));
      return;
    }}
    if (req.method === 'PUT' && req.url === '/im/v1/auth/solo-access-policy') {{
      if (req.headers['x-crewden-solo-bootstrap'] !== secret) {{
        res.writeHead(403, {{ 'content-type': 'application/json' }});
        res.end(JSON.stringify({{ detail: 'bad secret' }}));
        return;
      }}
      if (fs.existsSync({fail_policy_flag:?})) {{
        res.writeHead(500, {{ 'content-type': 'application/json' }});
        res.end(JSON.stringify({{ detail: 'policy sync forced failure' }}));
        return;
      }}
      fs.appendFileSync({policies_log:?}, body + '\n');
      res.writeHead(200, {{ 'content-type': 'application/json' }});
      res.end(JSON.stringify({{ ok: true }}));
      return;
    }}
    res.writeHead(404, {{ 'content-type': 'application/json' }});
    res.end(JSON.stringify({{ detail: 'not found' }}));
  }});
}});
srv.listen(port, host, () => console.log('IM listening on ' + port));
process.stdin.resume();
process.stdin.on('end', () => {{ srv.close(() => process.exit(0)); }});
process.on('SIGTERM', () => {{ srv.close(() => process.exit(0)); }});
"#,
        spawns_log = spawns_log.to_string_lossy(),
        policies_log = policies_log.to_string_lossy(),
        fail_policy_flag = root.join("fail-policy.flag").to_string_lossy(),
    );
    fs::write(fake_repo.join("apps/im-server/lib/main.js"), mock_im_main).unwrap();
    (mock_ts_path, fake_repo)
}
