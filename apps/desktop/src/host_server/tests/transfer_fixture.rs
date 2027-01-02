use super::*;

pub(super) fn install(root: &Path, admin_log: &Path, export_log: &Path) -> PathBuf {
    let fake_repo = root.join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head></head><body>bridge</body></html>",
    )
    .unwrap();
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    let mock_cli = format!(
        r#"const fs = require('node:fs');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {{
  const args = process.argv.slice(2);
  const sub = args[1];
  const input = JSON.parse(raw || '{{}}');
  fs.appendFileSync({admin_log:?}, JSON.stringify({{ sub, args, input }}) + '\n');
  if (sub === 'inspect-solo-assets') {{
    process.stdout.write(JSON.stringify({{
      ok: true, status: 200, data: {{
        solo_initialized: true,
        solo_default_model: 'deepseek-chat',
        team_node_status: {{ ownership: 'managed_online', node_id: 'node-team-1', node_name: 'MacBook', running: true, connected: true }},
        model_services: [{{
          provider_name: 'deepseek', display_name: 'DeepSeek', native: false, protocol: 'openai',
          base_url: 'https://api.deepseek.com/v1', auth_kind: 'api_key', credential_ready: true,
          models: [{{ name: 'deepseek-chat', id: 'deepseek-chat', display_name: 'DeepSeek Chat' }}],
          already_on_team_node: false, matched_team_provider_name: null
        }}],
        agents: [{{
          agent_id: 'writer', display_name: '写稿专家', description: '擅长技术文章', avatar_variant: 2,
          work_mode: 'single_thread', default_model: 'deepseek-chat', workspace_root: '/tmp/ws-writer',
          workspace_is_default: true, default_workspace_strategy: 'new_isolated',
          has_memory_files: true, has_heartbeat: true, role_chars: 120, role_within_limit: true,
          required_providers: ['deepseek'], required_worker_runtimes: ['dsh']
        }}]
      }}
    }}) + '\n');
    return;
  }}
  if (sub === 'import-solo-models') {{
    process.stdout.write(JSON.stringify({{
      ok: true, status: 200, data: {{
        ok: true, imported_providers: ['deepseek'], imported_models: ['deepseek-chat'],
        provider_name_map: {{ deepseek: 'deepseek' }}, model_name_map: {{ 'deepseek-chat': 'deepseek-chat' }},
        hot_reloaded: true, default_model: 'deepseek-chat'
      }}
    }}) + '\n');
    return;
  }}
  if (sub === 'prepare-solo-agent-clone') {{
    process.stdout.write(JSON.stringify({{
      ok: true, status: 200, data: {{
        ok: true, team_node_id: 'node-team-1', target_agent_id: 'writer-team',
        display_name: input.display_name || '写稿专家', collaboration_scope: input.collaboration_scope,
        workspace_root: '/tmp/team-ws-writer', imported_providers: ['deepseek'], imported_models: ['deepseek-chat'],
        memory_copied: input.memory_strategy === 'copy_snapshot',
        create_payload: {{
          agent_id: 'writer-team', display_name: input.display_name || '写稿专家',
          collaboration_scope: input.collaboration_scope, workspace_root: '/tmp/team-ws-writer'
        }},
        update_base_payload: {{ heartbeat: {{ enabled: true, interval_minutes: 30 }} }},
        custom_knowledge: {{ soul: 'Be crisp.' }}
      }}
    }}) + '\n');
    return;
  }}
  process.stdout.write(JSON.stringify({{ ok: true, status: 200, data: {{ ok: true }} }}) + '\n');
}});
"#,
        admin_log = admin_log.to_string_lossy()
    );
    fs::write(fake_repo.join("apps/node/lib/cli.js"), mock_cli).unwrap();

    fs::create_dir_all(fake_repo.join("apps/im-server/lib")).unwrap();
    let mock_im_export = format!(
        r#"const fs = require('node:fs');
const path = require('node:path');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {{
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--output-dir');
  const outDir = outIdx >= 0 ? args[outIdx + 1] : '.';
  const input = JSON.parse(raw || '{{}}');
  fs.appendFileSync({export_log:?}, JSON.stringify({{
    args,
    solo_mode_env: process.env.IM_SOLO_MODE || null,
    stdin: input
  }}) + '\n');
  const fileName = 'crewden-im-migration-20261211.tar.gz';
  const archivePath = path.join(outDir, fileName);
  fs.writeFileSync(archivePath, 'fake-tar-gz-bytes');
  const payload = {{
    ok: true,
    archive_path: archivePath,
    file_name: fileName,
    size_bytes: 17,
    admin_username: input.admin_username,
    public_url: input.public_url
  }};
  if (input.admin_username === 'admin_non_ntfs') {{
    payload.security_notice = '已导出到目标目录；该存储位置不支持 NTFS 私有权限隔离，部署完成后请及时删除。';
  }}
  process.stdout.write(JSON.stringify(payload) + '\n');
}});
"#,
        export_log = export_log.to_string_lossy()
    );
    fs::write(fake_repo.join("apps/im-server/lib/main.js"), mock_im_export).unwrap();
    fake_repo
}
