import { checkGatewayReply } from '@nano/product-contracts/im-chat-http';
import { expect, it, vi } from 'vitest';
import { connectFixtureGateway } from './control-fixture.js';
import { personalFixture } from './personal-fixture.js';
import { upsertAgentHealth } from '../src/agent-health.js';
import { catalogReads } from '../src/catalog-reads.js';

function insertHostedAgent(
  f: ReturnType<typeof personalFixture>,
  opts: { agentId: string; ownerId?: string; nodeId?: string; displayName?: string; workMode?: 'global' | 'single_thread'; mainRuntime?: string },
) {
  const now = new Date().toISOString();
  const ownerId = opts.ownerId ?? 'o1';
  f.db.prepare(`INSERT INTO agent_profiles(
    agent_id,owner_id,space_id,node_id,display_name,description,collaboration_scope,
    default_model,reasoning_effort,approval_mode,work_mode,main_runtime,worker_policy_json,
    workspace_root,workspace_is_default,profile_version,created_at,updated_at,
    heartbeat_json,skills_json,skills_selection_mode,tool_allowlist_json,model_fallbacks_json,features_json,is_stale
  ) VALUES(?,?,'company:default',?,?,?,'team','gpt-5','medium','codex',?,?,null,'/repo',0,1,?,?,null,'[]','explicit_denylist','[]','[]','{}',0)`).run(
    opts.agentId, ownerId, opts.nodeId ?? 'n', opts.displayName ?? opts.agentId, 'Managed agent', opts.workMode ?? 'global', opts.mainRuntime ?? 'dsh', now, now,
  );
  f.db.prepare("INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at) VALUES(?,?,?,?,?)").run(
    `u_${opts.agentId}`, `agent:${opts.agentId}`, opts.displayName ?? opts.agentId, ownerId, now,
  );
}

function setup() {
  const f = personalFixture();
  connectFixtureGateway(f);
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run(
    JSON.stringify(['task_graph', 'agent_creation', 'agent_management', 'node_management']),
  );
  f.db.prepare("UPDATE nodes SET alias='Mac Studio', version='1.4.2', last_heartbeat_at='2026-12-16T10:00:00Z', relay_enabled=1, reporting_enabled=0 WHERE node_id='n'").run();
  f.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,alias,status,version,last_error,relay_enabled,reporting_enabled) VALUES('node-offline','o1','mbp-home',NULL,'offline','1.3.0','heartbeat_timeout',0,1)").run();
  f.db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node-offline','o1',1)").run();
  f.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status,revoked_at) VALUES('node-revoked','o1','old-mac','offline','2026-12-01T00:00:00Z')").run();
  f.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('node-foreign','o2','other-mac','online')").run();

  const updatingNodes = new Set<string>();
  f.ctx.updates = {
    gate: (nodeId: string) => updatingNodes.has(nodeId),
    messageWait: () => null,
    view: (node: any) => ({
      installation: 'managed',
      current: { kind: 'managed', version: node.version || '1.4.2', platform: 'darwin-arm64', sha256: 'a'.repeat(64), source_commit: 'b'.repeat(40), updater_protocol: 1, data_epoch: 1 },
      target: { kind: 'managed', version: '1.5.0', platform: 'darwin-arm64', sha256: 'c'.repeat(64), source_commit: 'd'.repeat(40), updater_protocol: 1, data_epoch: 1 },
      operation: updatingNodes.has(node.node_id) ? { id: 'op1', request_id: 'r1', node_id: node.node_id, owner_id: 'o1', node_epoch: 1, target: {}, state: 'downloading', cancel_requested: false, relay_gated: false, updated_at: '2026-12-16T10:00:00Z' } : null,
      reason: updatingNodes.has(node.node_id) ? 'active' : node.status === 'online' ? 'available' : 'offline',
      available: !updatingNodes.has(node.node_id) && node.status === 'online',
      install_command: '',
    }),
  } as any;

  let workerRuntimes: any[] = [
    { runtime: 'dsh', display_name: 'DeepSeek Harness', enabled: true, available: true, resolved_path: null, detail: 'Built-in', model_probe_status: 'ready', default_model: 'gpt-5', models: [{ id: 'gpt-5', is_default: true }], checked_at: '2026-12-16T10:00:00Z' },
    { runtime: 'codex', display_name: 'Codex CLI', enabled: false, available: true, resolved_path: '/opt/homebrew/bin/codex', detail: 'Ready', model_probe_status: 'ready', default_model: 'o4-mini', models: [{ id: 'o4-mini' }], checked_at: '2026-12-16T10:00:00Z', auth_status: 'authenticated', ready_for_main: true, unready_reason: null },
    { runtime: 'acp:opencode', display_name: 'OpenCode ACP', acp: { command: 'opencode', args: ['acp'], mode: 'default', env_keys: ['OPENAI_API_KEY'], env: { OPENAI_API_KEY: 'sk-secret-must-not-leak' } }, enabled: true, available: true, resolved_path: '/usr/local/bin/opencode', detail: 'ACP ready', model_probe_status: 'ready', default_model: 'sonnet', models: [{ id: 'sonnet' }], checked_at: '2026-12-16T10:00:00Z', ready_for_main: true },
  ];
  let toolApprovalModel: string | null = 'gpt-5';

  f.ctx.gateway.request = async (_nodeId, method, args) => {
    if (method === 'node.capabilities.resolve') {
      return {
        capabilities: {
          models: [{ name: 'gpt-5', display_name: 'GPT-5', provider: 'openai', reasoning: null }, { name: 'claude-sonnet', provider: 'anthropic', reasoning: null }],
          skills: [], tools: [], features: [], tool_approval_model: toolApprovalModel, worker_runtimes: workerRuntimes,
        },
      };
    }
    if (method === 'node.workers.refresh') return { worker_runtimes: workerRuntimes };
    if (method === 'node.runtime_settings.update') {
      if (args.tool_approval_model === 'missing-model') return { error_code: 'unregistered_approval_model', message: 'Not registered' };
      if (Array.isArray(args.worker_runtimes)) {
        const enabledSet = new Set(args.worker_runtimes);
        workerRuntimes = workerRuntimes.map(item => ({ ...item, enabled: enabledSet.has(item.runtime) }));
      }
      if ('tool_approval_model' in args) toolApprovalModel = args.tool_approval_model ?? null;
      return { worker_runtimes: workerRuntimes, tool_approval_model: toolApprovalModel };
    }
    if (method === 'node.acp_workers.upsert') {
      const updated = {
        runtime: args.runtime_id, display_name: args.display_name, source: 'custom_acp',
        acp: { command: args.command, args: args.args, ...(args.mode !== undefined ? { mode: args.mode } : {}), env_keys: Array.isArray(args.env_updates) ? args.env_updates.filter((e: any) => e.value !== null).map((e: any) => e.key) : ['EXISTING_KEY'] },
        enabled: args.enable ?? true, available: true, resolved_path: `/usr/local/bin/${args.command}`, detail: 'ACP ready',
        model_probe_status: 'ready', default_model: null, models: [], checked_at: '2026-12-16T10:05:00Z', ready_for_main: true,
      };
      workerRuntimes = [...workerRuntimes.filter(item => item.runtime !== args.runtime_id), updated];
      return { worker_runtimes: workerRuntimes, catalog_item: updated };
    }
    if (method === 'node.acp_workers.delete') {
      if (args.runtime_id === 'acp:in-use') return { error_code: 'acp_worker_in_use_by_main_agent', message: 'In use' };
      if (args.runtime_id === 'acp:last-one') return { error_code: 'cannot_delete_last_enabled_runtime', message: 'Last enabled' };
      if (!workerRuntimes.some(item => item.runtime === args.runtime_id)) return { error_code: 'acp_worker_not_found', message: 'Not found' };
      workerRuntimes = workerRuntimes.filter(item => item.runtime !== args.runtime_id);
      return { worker_runtimes: workerRuntimes };
    }
    return null;
  };

  const ownerMsg = f.ctx.messaging.insertMessage('chat', 'u1', 'user', 'Manage my computers.', [], 'owner-node-msg', 'completed');
  const otherMsg = f.ctx.messaging.insertMessage('chat', 'u2', 'user', 'Rename owner node.', [], 'other-node-msg', 'completed');
  const call = async (extra: Record<string, unknown>) => {
    const args = { ...f.args, ...extra };
    const result = await f.service.handle(f.principal, 'pa.node.management', args);
    checkGatewayReply('pa.node.management', { type: 'pa.node.management.result', payload: { ok: true, result } }, args);
    return result;
  };
  return { ...f, call, ownerMsg, otherMsg, setUpdating: (id: string, on: boolean) => (on ? updatingNodes.add(id) : updatingNodes.delete(id)) };
}

it('lists owned non-revoked nodes with exact filtered agent_count, degraded failure_category without raw diagnostics, and update summary', async () => {
  const f = setup();
  insertHostedAgent(f, { agentId: 'bot-degraded', nodeId: 'n', displayName: 'Degraded Bot' });
  insertHostedAgent(f, { agentId: 'bot-deleting', nodeId: 'n', displayName: 'Deleting Bot' });
  f.db.prepare("INSERT INTO agent_deletions(agent_id,operation_id,request_id,owner_id,node_id,node_epoch,revision,profile_version,state) VALUES('bot-deleting','del1','req-del1','o1','n',1,1,1,'deleting')").run();
  insertHostedAgent(f, { agentId: 'bot-offline-degraded', nodeId: 'node-offline', displayName: 'Offline Bot' });

  upsertAgentHealth(f.db, { agent_id: 'bot-degraded', state: 'degraded', failure_category: 'rate_limited', failed_model: 'secret-model', detail: 'HTTP 429', turn_id: 't9' });
  upsertAgentHealth(f.db, { agent_id: 'bot-offline-degraded', state: 'degraded', failure_category: 'auth_failed', failed_model: 'secret-off', detail: 'raw' });

  const listed = await f.call({ action: 'list' });
  expect(listed.nodes.map((n: any) => n.node_id)).toEqual(['n', 'node-offline']);
  expect(listed.urls.settings).toMatch(/\/settings\/nodes$/);

  const online = listed.nodes[0];
  expect(online).toMatchObject({ display_name: 'Mac Studio', connected: true, version: '1.4.2' });
  expect(online.update).toMatchObject({ available: true, reason: 'available', current_version: '1.4.2', target_version: '1.5.0', operation_state: null });
  expect(online.agent_count).toBe(online.agents.length);
  expect(online.agents.map((a: any) => a.agent_id)).toEqual(['a', 'bot-degraded']);
  const degraded = online.agents.find((a: any) => a.agent_id === 'bot-degraded');
  expect(degraded).toMatchObject({ presence: 'degraded', failure_category: 'rate_limited', is_personal: false });
  expect(degraded.failed_model).toBeUndefined();
  expect(degraded.detail).toBeUndefined();

  const offline = listed.nodes[1];
  expect(offline).toMatchObject({ connected: false, status: 'offline', last_error: 'heartbeat_timeout', agent_count: 1 });
  expect(offline.agents[0]).toMatchObject({ agent_id: 'bot-offline-degraded', presence: 'offline' });
  expect(offline.agents[0].failure_category).toBeUndefined();
});

it('reads online node runtime settings with normalized source and env_keys only, and reports offline/updating gracefully', async () => {
  const f = setup();
  const online = await f.call({ action: 'get', target_node_id: 'n' });
  expect(online.runtime_error).toBeNull();
  expect(online.runtime_settings.enabled_worker_runtimes).toEqual(['dsh', 'acp:opencode']);
  expect(online.runtime_settings.tool_approval_model).toBe('gpt-5');
  expect(online.runtime_settings.registered_models.map((m: any) => m.name)).toEqual(['gpt-5', 'claude-sonnet']);
  expect(online.runtime_settings.worker_runtimes.find((r: any) => r.runtime === 'dsh').source).toBe('builtin');
  const acp = online.runtime_settings.worker_runtimes.find((r: any) => r.runtime === 'acp:opencode');
  expect(acp.source).toBe('custom_acp');
  expect(acp.acp).toEqual({ command: 'opencode', args: ['acp'], mode: 'default', env_keys: ['OPENAI_API_KEY'] });
  expect(JSON.stringify(online)).not.toContain('sk-secret-must-not-leak');

  expect((await f.call({ action: 'get', target_node_id: 'node-offline' })).runtime_error).toMatchObject({ code: 'node_offline' });
  f.setUpdating('n', true);
  expect((await f.call({ action: 'get', target_node_id: 'n' })).runtime_error).toMatchObject({ code: 'node_updating' });
});

it('renames both online and offline owned nodes while preserving relay/reporting flags and enforcing alias & auth bounds', async () => {
  const f = setup();
  const offlineRenamed = await f.call({ action: 'rename', target_node_id: 'node-offline', source_message_id: f.ownerMsg.id, alias: '  家里的 MacBook  ' });
  expect(offlineRenamed.status).toBe('updated');
  expect(offlineRenamed.node).toMatchObject({ alias: '家里的 MacBook', display_name: '家里的 MacBook', connected: false });
  expect(f.db.prepare('SELECT alias, relay_enabled, reporting_enabled FROM nodes WHERE node_id=?').get('node-offline')).toEqual({
    alias: '家里的 MacBook', relay_enabled: 0, reporting_enabled: 1,
  });

  for (const badAlias of ['   ', 'a'.repeat(81), 'bad\nline']) {
    await expect(f.call({ action: 'rename', target_node_id: 'n', source_message_id: f.ownerMsg.id, alias: badAlias }))
      .rejects.toMatchObject({ statusCode: 422, detail: { code: 'invalid_alias' } });
  }
  await expect(f.call({ action: 'rename', target_node_id: 'n', source_message_id: f.otherMsg.id, alias: 'Hijack' }))
    .rejects.toMatchObject({ statusCode: 403, detail: 'direct_owner_evidence_required' });
  await expect(f.call({ action: 'rename', target_node_id: 'node-foreign', source_message_id: f.ownerMsg.id, alias: 'Hijack' })).rejects.toMatchObject({ statusCode: 404 });
  await expect(f.call({ action: 'rename', target_node_id: 'node-revoked', source_message_id: f.ownerMsg.id, alias: 'Revoked' })).rejects.toMatchObject({ statusCode: 404 });

  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run(JSON.stringify(['agent_management']));
  await expect(f.call({ action: 'list' })).rejects.toMatchObject({ statusCode: 403, detail: { code: 'node_management_disabled' } });
});

it('executes refresh_workers, update_runtime_settings, upsert_acp_worker, and delete_acp_worker with error mapping and online/updating guards', async () => {
  const f = setup();
  expect((await f.call({ action: 'refresh_workers', target_node_id: 'n', source_message_id: f.ownerMsg.id })).worker_runtimes).toHaveLength(3);
  expect(await f.call({
    action: 'update_runtime_settings', target_node_id: 'n', source_message_id: f.ownerMsg.id,
    worker_runtimes: ['dsh', 'codex'], tool_approval_model: 'claude-sonnet',
  })).toMatchObject({ status: 'updated', enabled_worker_runtimes: ['dsh', 'codex'], tool_approval_model: 'claude-sonnet' });
  expect((await f.call({ action: 'update_runtime_settings', target_node_id: 'n', source_message_id: f.ownerMsg.id, tool_approval_model: null })).tool_approval_model).toBeNull();
  await expect(f.call({ action: 'update_runtime_settings', target_node_id: 'n', source_message_id: f.ownerMsg.id, tool_approval_model: 'missing-model' }))
    .rejects.toMatchObject({ statusCode: 422, detail: { code: 'unregistered_approval_model' } });

  const saved = await f.call({
    action: 'upsert_acp_worker', target_node_id: 'n', source_message_id: f.ownerMsg.id, runtime_id: 'acp:kimi',
    acp_worker: { display_name: 'Kimi CLI', command: 'kimi', args: ['--acp'], mode: 'agent', env_updates: [{ key: 'KIMI_TOKEN', value: 'raw-token-value-123' }], enable: true },
  });
  expect(saved.catalog_item.acp).toEqual({ command: 'kimi', args: ['--acp'], mode: 'agent', env_keys: ['KIMI_TOKEN'] });
  expect(JSON.stringify(saved)).not.toContain('raw-token-value-123');

  // PA upsert_acp_worker propagates 422 acp_worker_probe_failed cleanly when pre-write probe fails
  const prevReq = f.ctx.gateway.request;
  f.ctx.gateway.request = vi.fn(async (nodeId, action, payload, signal) => {
    if (action === 'node.acp_workers.upsert' && (payload as any)?.runtime_id === 'acp:bad-probe') {
      return { error_code: 'acp_worker_probe_failed', message: '未找到命令 bad-acp' };
    }
    return prevReq(nodeId, action, payload, signal);
  }) as typeof f.ctx.gateway.request;
  await expect(f.call({
    action: 'upsert_acp_worker', target_node_id: 'n', source_message_id: f.ownerMsg.id, runtime_id: 'acp:bad-probe',
    acp_worker: { display_name: 'Bad ACP', command: 'bad-acp', args: [] },
  })).rejects.toMatchObject({ statusCode: 422, detail: { code: 'acp_worker_probe_failed', message: '未找到命令 bad-acp' } });
  f.ctx.gateway.request = prevReq;

  // PA upsert_acp_worker MUST reject skip_probe and draft_probe_* bypasses
  await expect(f.call({
    action: 'upsert_acp_worker', target_node_id: 'n', source_message_id: f.ownerMsg.id, runtime_id: 'acp:kimi',
    acp_worker: { display_name: 'Kimi CLI', command: 'kimi', args: ['--acp'], skip_probe: true, enable: false },
  })).rejects.toMatchObject({ statusCode: 422, detail: { code: 'invalid_acp_worker' } });
  await expect(f.call({
    action: 'upsert_acp_worker', target_node_id: 'n', source_message_id: f.ownerMsg.id, runtime_id: 'acp:kimi',
    acp_worker: { display_name: 'Kimi CLI', command: 'kimi', args: ['--acp'], draft_probe_outcome: 'auth_required' },
  })).rejects.toMatchObject({ statusCode: 422, detail: { code: 'invalid_acp_worker' } });
  await expect(f.call({
    action: 'upsert_acp_worker', target_node_id: 'n', source_message_id: f.ownerMsg.id, runtime_id: 'acp:kimi',
    acp_worker: { display_name: 'Kimi CLI', command: 'kimi', args: ['--acp'], draft_probe_detail: 'forged' },
  })).rejects.toMatchObject({ statusCode: 422, detail: { code: 'invalid_acp_worker' } });

  // Verify bounded available_modes / default_mode survive PA node_management `get` rendering
  const originalRequest = f.ctx.gateway.request;
  f.ctx.gateway.request = vi.fn(async (nodeId, action, payload, signal) => {
    const res = await originalRequest(nodeId, action, payload, signal);
    const caps = (res as any)?.capabilities ?? res;
    if (action === 'node.capabilities.resolve' && caps && Array.isArray(caps.worker_runtimes)) {
      const wr = caps.worker_runtimes.map((item: any) =>
        item.runtime === 'acp:opencode'
          ? {
              ...item,
              acp: {
                ...item.acp,
                default_mode: 'default',
                available_modes: [
                  { id: 'default', name: 'Default', description: 'Ask before edits.' },
                  { id: 'auto', name: 'Auto', description: 'Approve routine actions automatically.' },
                ],
              },
            }
          : item,
      );
      return (res as any)?.capabilities
        ? { ...(res as any), capabilities: { ...caps, worker_runtimes: wr } }
        : { ...(res as any), worker_runtimes: wr };
    }
    return res;
  }) as typeof f.ctx.gateway.request;
  catalogReads(f.ctx).invalidateNode('n');
  const getWithModes = await f.call({ action: 'get', target_node_id: 'n' });
  const opencodeWithModes = getWithModes.runtime_settings.worker_runtimes.find((r: any) => r.runtime === 'acp:opencode');
  expect(opencodeWithModes.acp.default_mode).toBe('default');
  expect(opencodeWithModes.acp.available_modes).toEqual([
    { id: 'default', name: 'Default', description: 'Ask before edits.', risk_tier: 'conservative' },
    { id: 'auto', name: 'Auto', description: 'Approve routine actions automatically.', risk_tier: 'balanced' },
  ]);
  expect(opencodeWithModes.available_modes).toEqual(opencodeWithModes.acp.available_modes);
  expect(opencodeWithModes.default_mode).toBe('default');
  f.ctx.gateway.request = originalRequest;

  expect(await f.call({ action: 'delete_acp_worker', target_node_id: 'n', source_message_id: f.ownerMsg.id, runtime_id: 'acp:kimi' })).toMatchObject({ status: 'deleted', runtime_id: 'acp:kimi' });
  await expect(f.call({ action: 'delete_acp_worker', target_node_id: 'n', source_message_id: f.ownerMsg.id, runtime_id: 'acp:in-use' })).rejects.toMatchObject({ statusCode: 409, detail: { code: 'acp_worker_in_use_by_main_agent' } });
  await expect(f.call({ action: 'delete_acp_worker', target_node_id: 'n', source_message_id: f.ownerMsg.id, runtime_id: 'acp:last-one' })).rejects.toMatchObject({ statusCode: 409, detail: { code: 'cannot_delete_last_enabled_runtime' } });
  await expect(f.call({ action: 'delete_acp_worker', target_node_id: 'n', source_message_id: f.ownerMsg.id, runtime_id: 'acp:missing' })).rejects.toMatchObject({ statusCode: 404, detail: { code: 'acp_worker_not_found' } });

  await expect(f.call({ action: 'refresh_workers', target_node_id: 'node-offline', source_message_id: f.ownerMsg.id })).rejects.toMatchObject({ statusCode: 503, detail: { code: 'node_offline' } });
  f.setUpdating('n', true);
  await expect(f.call({ action: 'update_runtime_settings', target_node_id: 'n', source_message_id: f.ownerMsg.id, tool_approval_model: null })).rejects.toMatchObject({ statusCode: 409, detail: { code: 'node_updating' } });
  catalogReads(f.ctx).invalidateNode('n');
});
