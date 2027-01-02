import { PaOperations } from '../src/pa-operations.js';
import { checkGatewayReply } from '@nano/product-contracts/im-chat-http';
import { expect, it } from 'vitest';
import { connectFixtureGateway } from './control-fixture.js';
import { personalFixture } from './personal-fixture.js';
import { writeSettingsSnapshot } from '../src/agent-settings.js';
import { catalogReads } from '../src/catalog-reads.js';
import { managementNeedsApproval, parsePartialAgentChanges, sensitiveTools } from '../src/personal-agent-management.js';

function insertManagedAgent(
  f: ReturnType<typeof personalFixture>,
  opts: {
    agentId: string; ownerId?: string; spaceId?: string; nodeId?: string; displayName?: string;
    workMode?: 'global' | 'single_thread'; scope?: 'team' | 'project' | 'owner_only';
    workspaceRoot?: string | null; defaultModel?: string | null; features?: Record<string, boolean>;
    tools?: string[]; skills?: string[]; lifecycleDesired?: 'enabled' | 'disabled';
  },
) {
  const now = new Date().toISOString();
  const ownerId = opts.ownerId ?? 'o1', spaceId = opts.spaceId ?? 'company:default', nodeId = opts.nodeId ?? 'n';
  f.db.prepare(`INSERT INTO agent_profiles(
    agent_id,owner_id,space_id,node_id,display_name,description,collaboration_scope,
    default_model,reasoning_effort,approval_mode,work_mode,worker_policy_json,
    workspace_root,workspace_is_default,profile_version,created_at,updated_at,
    heartbeat_json,skills_json,skills_selection_mode,tool_allowlist_json,model_fallbacks_json,features_json,is_stale
  ) VALUES(?,?,?,?,?,?,?, ?,?,?,?,?, ?,?,1,?,?, ?,?,'explicit_denylist',?,?,?,0)`).run(
    opts.agentId, ownerId, spaceId, nodeId, opts.displayName ?? opts.agentId, 'Managed helper',
    opts.scope ?? 'team', opts.defaultModel === undefined ? 'gpt-5' : opts.defaultModel, 'medium', 'codex',
    opts.workMode ?? 'global', null, opts.workspaceRoot === undefined ? `/repos/${opts.agentId}` : opts.workspaceRoot,
    0, now, now, null, JSON.stringify(opts.skills ?? ['disabled-one']),
    JSON.stringify(opts.tools ?? ['read', 'bash']), JSON.stringify([]),
    JSON.stringify(opts.features ?? { intelligent_ui: false, task_graph: false, dreaming: false, cron_scheduling: false, heartbeat: false, proactive_planning: false }),
  );
  f.db.prepare("INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at) VALUES(?,?,?,?,?)").run(
    `u_${opts.agentId}`, `agent:${opts.agentId}`, opts.displayName ?? opts.agentId, ownerId, now,
  );
  if (opts.lifecycleDesired === 'disabled') {
    f.db.prepare("UPDATE agent_lifecycle SET desired='disabled' WHERE agent_id=?").run(opts.agentId);
  }
}

function setup() {
  const f = personalFixture();
  connectFixtureGateway(f);
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run(JSON.stringify(['task_graph', 'agent_creation', 'agent_management']));
  f.db.prepare("UPDATE nodes SET alias='Mac Studio' WHERE node_id='n'").run();
  f.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,alias,status) VALUES('node-b','o1','macbook','Work MacBook','online')").run();
  f.db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node-b','o1',1)").run();
  const baseConn = f.ctx.gateway.nodes.get('n')!;
  f.ctx.gateway.nodes.set('node-b', { ...baseConn, node_id: 'node-b' });

  const roles = new Map<string, { content: string; version: string | null }>([
    ['nano-manager', { content: 'Own Nano engineering delivery.', version: 'v1' }],
    ['unset-role', { content: '', version: null }],
  ]);
  const appliedIntents: any[] = [];
  const memoryModeByAgent: Record<string, string> = {};
  let catalogShouldFail = false;

  f.ctx.gateway.request = async (_node, method, args) => {
    if (method === 'agent.capabilities.resolve') {
      if (catalogShouldFail) throw Object.assign(new Error('timeout'), { statusCode: 504 });
      return {
        capabilities: {
          models: [
            { name: 'gpt-5', provider: 'openai', reasoning: { kind: 'selectable', levels: ['low', 'medium', 'high'], default: 'medium' } },
            { name: 'gpt-5.4', provider: 'openai', reasoning: { kind: 'fixed' } },
          ],
          skills: [
            { name: 'disabled-one', description: 'Heavy description omitted', default_on: true, source_group: 'global' },
            { name: 'nano-ongoing-work', description: 'Also omitted', default_on: true, source_group: 'global' },
          ],
          tools: [
            { name: 'read', description: 'Read files', default_on: true },
            { name: 'bash', description: 'Shell', default_on: true },
            { name: 'schedule_create', description: 'Create schedule', default_on: false },
            { name: 'schedule_list', description: 'List schedule', default_on: false },
            { name: 'schedule_view', description: 'View schedule', default_on: false },
            { name: 'schedule_edit', description: 'Edit schedule', default_on: false },
            { name: 'workspace_custom', description: 'Plugin tool', source_group: 'workspace' },
          ],
          features: [{
            key: 'cron_scheduling', label_i18n: 'settings.cron', help_i18n: 'settings.cronHelp', default_on: false, available: true,
            requires: { features: [], tools: ['schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'], skills: [] },
          }],
          platform_default_model: 'gpt-5',
          inherited_approval_rules: 'codex',
          ...(memoryModeByAgent[args.agent_id] ? { memory_mode: memoryModeByAgent[args.agent_id] } : {}),
        },
      };
    }
    if (method === 'node.agent.role.request') {
      if (memoryModeByAgent[args.agent_id] === 'legacy') return { error: 'role_unavailable' };
      const current = roles.get(args.agent_id) ?? { content: '', version: null };
      if (!args.update) return { role: current, recoverable: args.recovery?.action === 'check' };
      if (args.update.version !== current.version) return { error: 'role_conflict' };
      if (args.update.content.length > 2000) return { error: 'role_too_long' };
      const next = { content: args.update.content, version: args.update.content ? `v${Date.now()}` : null };
      roles.set(args.agent_id, next);
      return { role: next, recoverable: args.recovery?.action === 'save' };
    }
    if (method === 'agent.config.apply') {
      appliedIntents.push(args);
      return { status: 'applied', operation_id: args.operation_id, candidate_fingerprint: args.candidate_fingerprint, agent: args.agent };
    }
    return null;
  };

  const ownerMsg = f.ctx.messaging.insertMessage('chat', 'u1', 'user', 'Update nano-manager settings.', [], 'owner-manage', 'completed');
  const call = async (extra: Record<string, unknown>) => {
    const args = { ...f.args, ...extra };
    const result = await f.service.handle(f.principal, 'pa.agent.management', args);
    checkGatewayReply('pa.agent.management', { type: 'pa.agent.management.result', payload: { ok: true, result } }, args);
    return result;
  };
  return {
    ...f, call, ownerMsg, appliedIntents, roles,
    setMemoryMode: (agentId: string, mode: string) => { memoryModeByAgent[agentId] = mode; },
    setCatalogFail: (value: boolean) => { catalogShouldFail = value; },
  };
}

it('lists cross-node owned non-PA agents without creating chats and filters PA, foreign, deleting, and inaccessible-space agents', async () => {
  const f = setup();
  expect(await f.call({ action: 'list' })).toEqual({ agents: [] });

  insertManagedAgent(f, { agentId: 'nano-manager', nodeId: 'node-b', displayName: '禅', workspaceRoot: '/Users/czj/Repos/nano-multiagent', lifecycleDesired: 'enabled' });
  insertManagedAgent(f, { agentId: 'paused-bot', nodeId: 'n', displayName: 'Paused', lifecycleDesired: 'disabled' });
  f.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('foreign-n','o2','OtherMac','online')").run();
  insertManagedAgent(f, { agentId: 'foreign-agent', ownerId: 'o2', nodeId: 'foreign-n' });
  insertManagedAgent(f, { agentId: 'deleting-agent', nodeId: 'n' });
  f.db.prepare("INSERT INTO agent_deletions(agent_id,operation_id,request_id,owner_id,node_id,node_epoch,revision,profile_version,state) VALUES('deleting-agent','op-d','req-d','o1','n',1,1,1,'deleting')").run();

  const convCountBefore = (f.db.prepare('SELECT COUNT(*) AS c FROM conversations').get() as any).c;
  const listed = await f.call({ action: 'list' });
  expect((f.db.prepare('SELECT COUNT(*) AS c FROM conversations').get() as any).c).toBe(convCountBefore);
  expect(listed.agents.map((a: any) => a.agent_id)).toEqual(['nano-manager', 'paused-bot']);
  expect(listed.agents[0]).toMatchObject({
    agent_id: 'nano-manager', display_name: '禅', node_id: 'node-b', node_name: 'Work MacBook',
    node_online: true, presence: 'online', lifecycle_desired: 'enabled', workspace_root: '/Users/czj/Repos/nano-multiagent',
  });
  expect(listed.agents[0]).not.toHaveProperty('failure_category');
  expect(listed.agents[0].urls.settings).toContain('/settings/agents/nano-manager');
  expect(listed.agents[0].urls.chat).toBeUndefined();
  expect(listed.agents[1].lifecycle_desired).toBe('disabled');

  f.db.prepare("UPDATE users SET personal_space_enabled=1 WHERE id='u1'").run();
  f.db.prepare("UPDATE agent_profiles SET space_id='company:default' WHERE agent_id='a'").run();
  f.db.prepare("UPDATE users SET membership_status='suspended' WHERE id='u1'").run();
  await expect(f.call({ action: 'list' })).rejects.toMatchObject({statusCode:403});
  await expect(f.call({ action: 'get', target_agent_id: 'nano-manager' })).rejects.toMatchObject({statusCode:403});
});

it('returns compact de-duplicated online get payload and gracefully degrades on offline, legacy, timeout, or pending workspace', async () => {
  const f = setup();
  insertManagedAgent(f, { agentId: 'nano-manager', nodeId: 'node-b', displayName: '禅', workspaceRoot: '/Users/czj/Repos/nano-multiagent' });
  insertManagedAgent(f, { agentId: 'unset-role', nodeId: 'node-b', workspaceRoot: null });

  const online = await f.call({ action: 'get', target_agent_id: 'nano-manager' });
  expect(online).toMatchObject({
    config_source: 'current', pending_operation: null,
    node: { node_id: 'node-b', node_name: 'Work MacBook', online: true, updating: false, presence: 'online' },
    agent: { agent_id: 'nano-manager', workspace_root: '/Users/czj/Repos/nano-multiagent', skills: ['disabled-one'], skills_selection_mode: 'explicit_denylist' },
    role: { status: 'loaded', content: 'Own Nano engineering delivery.', version: 'v1' },
  });
  expect(online.agent).not.toHaveProperty('owner_id');
  expect(online.agent).not.toHaveProperty('space_id');
  expect(online).not.toHaveProperty('last_known_summary');
  expect(online.capabilities.features[0]).not.toHaveProperty('label_i18n');
  expect(online.capabilities.features[0]).not.toHaveProperty('help_i18n');
  expect(online.capabilities.skills[0]).not.toHaveProperty('enabled');
  expect(online.node).not.toHaveProperty('failure_category');

  const unset = await f.call({ action: 'get', target_agent_id: 'unset-role' });
  expect(unset.catalog_error?.code).toBe('workspace_pending');
  expect(unset.role).toEqual({ status: 'loaded', content: '', version: null });

  f.setMemoryMode('nano-manager', 'legacy');
  catalogReads(f.ctx).invalidateNode('node-b');
  expect((await f.call({ action: 'get', target_agent_id: 'nano-manager' })).role).toEqual({ status: 'unavailable', reason: 'legacy_memory_mode' });
  f.setMemoryMode('nano-manager', 'document');
  catalogReads(f.ctx).invalidateNode('node-b');

  f.setCatalogFail(true);
  const timedOut = await f.call({ action: 'get', target_agent_id: 'nano-manager' });
  expect(timedOut.catalog_error?.code).toBe('timeout');
  expect(timedOut.agent.workspace_root).toBe('/Users/czj/Repos/nano-multiagent');
  expect(timedOut.role.status).toBe('loaded');
  f.setCatalogFail(false);

  const profileRow = f.db.prepare("SELECT * FROM agent_profiles WHERE agent_id='nano-manager'").get() as any;
  writeSettingsSnapshot(f.ctx, profileRow, 'configuration', {
    skills_selection_mode: 'explicit_denylist', models: [{ name: 'gpt-5', source: 'explicit' }], skills: [{ name: 'disabled-one', enabled: false }],
  }, new Date().toISOString());
  f.ctx.gateway.nodes.delete('node-b');
  const offline = await f.call({ action: 'get', target_agent_id: 'nano-manager' });
  expect(offline.node.online).toBe(false);
  expect(offline.config_source).toBe('last_known');
  expect(offline.last_known_summary).toMatchObject({ disabled_skills: ['disabled-one'] });
  expect(offline.role).toEqual({ status: 'unavailable', reason: 'node_offline' });
  expect(offline.node.presence).toBe('online');
});

it('reports avatar presence from the node status record, with offline covering a stored failure and degraded carrying only a category', async () => {
  const f = setup();
  const markerModel = 'presence-leak-model';
  const markerDetail = 'presence-leak-detail sk-secret';
  const markerTurn = 'presence-leak-turn';
  const stamp = new Date().toISOString();
  const writeHealth = (agentId: string, state: 'healthy' | 'degraded', category: string | null) => {
    f.db.prepare(`INSERT INTO agent_health(
      agent_id,state,health_epoch,failure_category,failed_model,consecutive_failures,last_failure_at,last_failure_turn_id,detail,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
      agentId, state, 1, category, markerModel, state === 'degraded' ? 3 : 0,
      state === 'degraded' ? stamp : null, markerTurn, markerDetail, stamp,
    );
  };

  insertManagedAgent(f, { agentId: 'healthy-live', nodeId: 'node-b', displayName: 'Healthy' });
  insertManagedAgent(f, { agentId: 'healthy-row', nodeId: 'node-b', displayName: 'Recovered' });
  writeHealth('healthy-row', 'healthy', 'auth_failed');
  insertManagedAgent(f, { agentId: 'offline-degraded', nodeId: 'n', displayName: 'Away' });
  f.db.prepare("UPDATE nodes SET status='offline' WHERE node_id='n'").run();
  writeHealth('offline-degraded', 'degraded', 'auth_failed');
  f.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,alias,status) VALUES('node-c','o1','studio','Studio','online')").run();
  f.db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node-c','o1',1)").run();
  const baseConn = f.ctx.gateway.nodes.get('n')!;
  f.ctx.gateway.nodes.set('node-c', { ...baseConn, node_id: 'node-c' });
  insertManagedAgent(f, { agentId: 'degraded-live', nodeId: 'node-c', displayName: 'Stuck', defaultModel: 'gpt-5' });
  writeHealth('degraded-live', 'degraded', 'rate_limited');
  insertManagedAgent(f, { agentId: 'degraded-blank', nodeId: 'node-c', displayName: 'Blank' });
  writeHealth('degraded-blank', 'degraded', null);
  f.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('node-d','o1','unlinked','online')").run();
  f.db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node-d','o1',1)").run();
  insertManagedAgent(f, { agentId: 'status-online-unlinked', nodeId: 'node-d', displayName: 'Recorded' });

  const listed = await f.call({ action: 'list' });
  const byId = Object.fromEntries(listed.agents.map((agent: any) => [agent.agent_id, agent]));
  expect(byId['healthy-live']).toMatchObject({ node_online: true, presence: 'online', default_model: 'gpt-5' });
  expect(byId['healthy-live']).not.toHaveProperty('failure_category');
  expect(byId['healthy-row']).toMatchObject({ presence: 'online' });
  expect(byId['healthy-row']).not.toHaveProperty('failure_category');
  expect(byId['offline-degraded']).toMatchObject({ node_online: true, presence: 'offline' });
  expect(byId['offline-degraded']).not.toHaveProperty('failure_category');
  expect(byId['degraded-live']).toMatchObject({
    node_online: true, presence: 'degraded', failure_category: 'rate_limited', default_model: 'gpt-5',
  });
  expect(byId['degraded-blank']).toMatchObject({ presence: 'degraded', failure_category: 'execution_failed' });
  expect(byId['status-online-unlinked']).toMatchObject({ node_online: false, presence: 'online' });
  expect(byId['status-online-unlinked']).not.toHaveProperty('failure_category');
  const listedText = JSON.stringify(listed);
  expect(listedText).not.toContain(markerModel);
  expect(listedText).not.toContain(markerDetail);
  expect(listedText).not.toContain(markerTurn);
  expect(listedText).not.toContain('failed_model');
  expect(listedText).not.toContain('last_failure_turn_id');

  const degraded = await f.call({ action: 'get', target_agent_id: 'degraded-live' });
  expect(degraded.node).toMatchObject({ online: true, presence: 'degraded', failure_category: 'rate_limited' });
  expect(degraded.agent.default_model).toBe('gpt-5');
  const offline = await f.call({ action: 'get', target_agent_id: 'offline-degraded' });
  expect(offline.node).toMatchObject({ online: true, presence: 'offline' });
  expect(offline.node).not.toHaveProperty('failure_category');
  const unlinked = await f.call({ action: 'get', target_agent_id: 'status-online-unlinked' });
  expect(unlinked.node).toMatchObject({ online: false, presence: 'online' });
  const detailText = JSON.stringify({ degraded, offline, unlinked });
  expect(detailText).not.toContain(markerModel);
  expect(detailText).not.toContain(markerDetail);
  expect(detailText).not.toContain(markerTurn);

  const reject = (result: unknown) => {
    expect(() => checkGatewayReply('pa.agent.management', {
      type: 'pa.agent.management.result', payload: { ok: true, result },
    }, { action: 'list' })).toThrow(/Invalid IM receipt/);
  };
  const offlineWithCategory = structuredClone(listed);
  offlineWithCategory.agents.find((agent: any) => agent.agent_id === 'offline-degraded').failure_category = 'auth_failed';
  reject(offlineWithCategory);
  const missingCategory = structuredClone(listed);
  delete missingCategory.agents.find((agent: any) => agent.agent_id === 'degraded-live').failure_category;
  reject(missingCategory);
  const withDiagnostic = structuredClone(listed);
  withDiagnostic.agents.find((agent: any) => agent.agent_id === 'degraded-live').failed_model = markerModel;
  reject(withDiagnostic);
});

it('applies partial patch updates with null clearing, feature dependency enforcement, optimistic locking, and strict field rejection', async () => {
  const f = setup();
  insertManagedAgent(f, { agentId: 'nano-manager', nodeId: 'node-b', displayName: '禅' });
  insertManagedAgent(f, { agentId: 'single-bot', nodeId: 'node-b', workMode: 'single_thread' });

  const updated = await f.call({
    action: 'update', target_agent_id: 'nano-manager', source_message_id: f.ownerMsg.id, expected_profile_version: 1,
    changes: { display_name: '禅 · 主程', default_model: null, skills: [] },
  });
  expect(updated).toMatchObject({
    status: 'updated',
    agent: {
      agent_id: 'nano-manager', display_name: '禅 · 主程', default_model: null, skills: [],
      skills_selection_mode: 'explicit_denylist', workspace_root: '/repos/nano-manager', profile_version: 2,
    },
  });
  expect(updated.agent.tool_allowlist).toEqual(['read', 'bash']);

  await expect(f.call({
    action: 'update', target_agent_id: 'nano-manager', source_message_id: f.ownerMsg.id,
    expected_profile_version: 2, changes: { features: { cron_scheduling: true } },
  })).rejects.toMatchObject({ statusCode: 422 });

  const withCron = await f.call({
    action: 'update', target_agent_id: 'nano-manager', source_message_id: f.ownerMsg.id, expected_profile_version: 2,
    changes: { features: { cron_scheduling: true }, tool_allowlist: ['read', 'bash', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'] },
  });
  expect(withCron.agent.features).toMatchObject({ cron_scheduling: true, dreaming: false });
  expect(withCron.agent.profile_version).toBe(3);

  await expect(f.call({
    action: 'update', target_agent_id: 'nano-manager', source_message_id: f.ownerMsg.id,
    expected_profile_version: 2, changes: { display_name: 'Stale' },
  })).rejects.toMatchObject({ statusCode: 409, detail: { code: 'profile_version_conflict' } });

  await expect(f.call({
    action: 'update', target_agent_id: 'single-bot', source_message_id: f.ownerMsg.id,
    expected_profile_version: 1, changes: { worker_policy: { default_runtime: 'dsh' } },
  })).rejects.toMatchObject({ statusCode: 422, detail: { code: 'invalid_worker_policy' } });

  f.ctx.gateway.nodes.delete('node-b');
  await expect(f.call({
    action: 'update', target_agent_id: 'nano-manager', source_message_id: f.ownerMsg.id,
    expected_profile_version: 3, changes: { display_name: 'Offline edit' },
  })).rejects.toMatchObject({ statusCode: 409, detail: { code: 'agent_node_offline' } });

  expect(() => parsePartialAgentChanges({})).toThrow();
  for (const bad of [
    { workspace_root: '/tmp/other' }, { work_mode: 'single_thread' }, { initial_role: 'abc' },
    { dreaming: true }, { owner_id: 'o2' }, { unknown_key: 1 }, { skills_selection_mode: 'explicit_allowlist' },
  ]) expect(() => parsePartialAgentChanges(bad)).toThrow();
});

it('supports ROLE.md read/update/clear with length limit, version conflict, offline errors, and enforces PA self & ownerMessage guards', async () => {
  const f = setup();
  insertManagedAgent(f, { agentId: 'nano-manager', nodeId: 'node-b' });

  await expect(f.call({ action: 'get', target_agent_id: 'a' })).rejects.toMatchObject({
    statusCode: 403, detail: { code: 'personal_agent_self_managed_in_settings' },
  });

  const observed = f.ctx.messaging.insertMessage('peer', 'u1', 'user', 'Change model.', [], 'obs-1', 'completed');
  const other = f.ctx.messaging.insertMessage('peer', 'u2', 'user', 'Change model.', [], 'oth-1', 'completed');
  for (const badMsg of [observed.id, other.id, 'missing']) {
    await expect(f.call({
      action: 'update', target_agent_id: 'nano-manager', source_message_id: badMsg,
      expected_profile_version: 1, changes: { display_name: 'Blocked' },
    })).rejects.toMatchObject({ statusCode: 403 });
    await expect(f.call({
      action: 'update_role', target_agent_id: 'nano-manager', source_message_id: badMsg,
      expected_role_version: 'v1', content: 'Blocked',
    })).rejects.toMatchObject({ statusCode: 403 });
  }

  expect(await f.call({ action: 'get_role', target_agent_id: 'nano-manager' }))
    .toMatchObject({ agent_id: 'nano-manager', content: 'Own Nano engineering delivery.', version: 'v1' });

  await expect(f.call({
    action: 'update_role', target_agent_id: 'nano-manager', source_message_id: f.ownerMsg.id,
    expected_role_version: 'v1', content: 'x'.repeat(2001),
  })).rejects.toMatchObject({ statusCode: 422, detail: { code: 'role_too_long' } });

  const saved = await f.call({
    action: 'update_role', target_agent_id: 'nano-manager', source_message_id: f.ownerMsg.id,
    expected_role_version: 'v1', content: 'Own Nano engineering and releases.',
  });
  expect(saved).toMatchObject({ status: 'updated', content: 'Own Nano engineering and releases.' });
  expect(saved.version).not.toBe('v1');

  await expect(f.call({
    action: 'update_role', target_agent_id: 'nano-manager', source_message_id: f.ownerMsg.id,
    expected_role_version: 'v1', content: 'Stale overwrite',
  })).rejects.toMatchObject({ statusCode: 409, detail: { code: 'role_conflict' } });

  expect(saved.recoverable).toBe(true);
  await expect(f.call({
    action: 'update_role', target_agent_id: 'nano-manager', source_message_id: f.ownerMsg.id,
    expected_role_version: saved.version, content: '',
  })).rejects.toMatchObject({ statusCode: 409, detail: { code: 'owner_approval_required' } });
  expect(f.roles.get('nano-manager')?.content).toBe(saved.content);
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","agent_management"]');
  const operation = await f.service.handle(f.principal, 'pa.operation', {
    ...f.args, action: 'request', operation: 'agent.update_role', source_message_id: f.ownerMsg.id, request_key: 'clear-role',
    args: { agent_id: 'nano-manager', expected_role_version: saved.version, content: '' },
  });
  expect(operation.status).toBe('pending');
  expect(f.roles.get('nano-manager')?.content).toBe(saved.content);
  const cleared = await new PaOperations(f.service).decide(f.ctx.identity.user('u1')!, operation.operation_ref, { revision: operation.revision, decision: 'confirm' });
  expect(cleared.status).toBe('completed');
  expect(f.roles.get('nano-manager')).toEqual({ content: '', version: null });

  f.ctx.gateway.nodes.delete('node-b');
  await expect(f.call({ action: 'get_role', target_agent_id: 'nano-manager' })).rejects.toMatchObject({
    statusCode: 503, detail: { code: 'agent_node_offline' },
  });

  // Server-side defense-in-depth: disabling agent_management in PA profile rejects direct RPCs
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run(JSON.stringify(['task_graph', 'agent_creation']));
  await expect(f.call({ action: 'list' })).rejects.toMatchObject({
    statusCode: 403, detail: { code: 'agent_management_disabled' },
  });
});

it('does not let PA override or clear the approval strategy', async () => {
  const f = setup();
  insertManagedAgent(f, {agentId:'managed', nodeId:'node-b'});
  for (const approval_mode of ['cc', null]) {
    await expect(f.call({
      action:'update',target_agent_id:'managed',source_message_id:f.ownerMsg.id,
      expected_profile_version:1,changes:{approval_mode},
    })).rejects.toMatchObject({statusCode:422,detail:{code:'approval_mode_locked'}});
  }
  expect(f.db.prepare("SELECT approval_mode,profile_version FROM agent_profiles WHERE agent_id='managed'").get())
    .toMatchObject({approval_mode:'codex',profile_version:1});
});

it('resets inherited model and effort only on runtime change and blocks an unavailable switch', async () => {
  const f=setup();
  insertManagedAgent(f,{agentId:'managed'});
  const request=f.ctx.gateway.request;
  f.ctx.gateway.request=async(node,method,args)=>method==='node.capabilities.resolve'
    ? {capabilities:{models:[],worker_runtimes:[{runtime:'codex',ready_for_main:true}]}}
    : request(node,method,args);
  const update=(expected_profile_version:number,changes:Record<string,unknown>)=>f.call({
    action:'update',target_agent_id:'managed',source_message_id:f.ownerMsg.id,expected_profile_version,changes});
  await update(1,{display_name:'Changed'});
  expect(f.appliedIntents[0].agent).toMatchObject({default_model:'gpt-5',reasoning_effort:'medium'});
  await update(2,{main_runtime:'codex'});
  expect(f.appliedIntents[1].agent).toMatchObject({main_runtime:'codex',default_model:null,reasoning_effort:null});
  await expect(update(3,{main_runtime:'dsh'})).rejects.toMatchObject({statusCode:422});
  expect(f.appliedIntents).toHaveLength(2);
});

it('recovers an engine-only switch to DSH after losing its first receipt', async () => {
  const f = setup();
  insertManagedAgent(f, {agentId:'managed'});
  f.db.prepare("UPDATE agent_profiles SET main_runtime='codex',default_model=NULL WHERE agent_id='managed'").run();
  let receipt: any;
  let available = false;
  f.ctx.gateway.request = async (_node, method, args) => {
    if (method === 'node.capabilities.resolve') return {capabilities:{models:['api'],platform_default_model:'api'}};
    if (method === 'agent.config.apply') {
      receipt = {status:'applied',operation_id:args.operation_id,candidate_fingerprint:args.candidate_fingerprint,agent:args.agent};
    }
    return available ? receipt : null;
  };
  const update = () => f.call({action:'update',target_agent_id:'managed',source_message_id:f.ownerMsg.id,
    expected_profile_version:1,changes:{main_runtime:'dsh'}});
  await expect(update()).rejects.toMatchObject({statusCode:503});
  available = true;
  await expect(update()).resolves.toMatchObject({status:'updated',agent:{main_runtime:'dsh',profile_version:2}});
});

it('blocks high-impact changes on the old route and rechecks the original tool before approval', async () => {
  const f = setup();
  insertManagedAgent(f, { agentId: 'nano-manager', nodeId: 'node-b', scope: 'owner_only' });
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","agent_management"]');
  const changes = { collaboration_scope: 'team', display_name: 'Expanded' };
  const args = { target_agent_id: 'nano-manager', source_message_id: f.ownerMsg.id, expected_profile_version: 1 };
  for (const patch of [changes, { tool_allowlist: ['read', 'bash', 'computer_use'] }, { features: { computer_use: true } }]) {
    await expect(f.call({ ...args, action: 'update', changes: patch, approved: true }))
      .rejects.toMatchObject({ statusCode: 409, detail: { code: 'owner_approval_required' } });
  }
  expect(f.appliedIntents).toHaveLength(0);
  const request = { ...f.args, action: 'request', operation: 'agent.update', args: { agent_id: 'nano-manager', expected_profile_version: 1, changes }, source_message_id: f.ownerMsg.id, request_key: 'expand' };
  const card = await f.service.handle(f.principal, 'pa.operation', request);
  expect(card.status).toBe('pending');
  expect(f.appliedIntents).toHaveLength(0);
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden"]');
  await expect(new PaOperations(f.service).decide(f.ctx.identity.user('u1')!, card.operation_ref, { revision: card.revision, decision: 'confirm' })).resolves.toMatchObject({ status: 'stale' });
  expect(f.appliedIntents).toHaveLength(0);
});

it('updates the PA by the owner path only and keeps self-grants outside the card catalog', async () => {
  const f = setup();
  f.db.prepare("UPDATE agent_profiles SET work_mode='global',features_json=?,tool_allowlist_json=? WHERE agent_id='a'")
    .run(JSON.stringify({ task_graph: false, cron_scheduling: false, proactive_planning: false, intelligent_ui: false }), '["crewden"]');
  const call = (operation: string, args: Record<string, unknown>) => f.service.handle(f.principal, 'pa.operation', {
    ...f.args, action: operation === 'pa.profile' ? 'query' : 'request', operation, args, request_key: 'self', source_message_id: f.ownerMsg.id,
  });
  const profile = await call('pa.profile', {});
  const params = { expected_profile_version: profile.profile_version };
  await expect(call('pa.update', { ...params, changes: { tool_allowlist: ['agent_management'] } })).rejects.toMatchObject({ statusCode: 403 });
  await expect(call('pa.update', { ...params, changes: { features: { computer_use: true } } })).rejects.toMatchObject({ statusCode: 403 });
  const saved = await call('pa.update', { ...params, changes: { display_name: '小林' } });
  expect(saved).toMatchObject({ status: 'completed', result: { agent: { display_name: '小林' } } });
  expect((await call('pa.profile', {})).display_name).toBe('小林');
  expect(f.db.prepare("SELECT display_name FROM personal_agent_bindings WHERE agent_id='a'").get()).toMatchObject({ display_name: '小林' });
});

it('waits for a private deletion decision, rejects changed impact, preserves workspace and starts the real stop once', async () => {
  const f = setup();
  insertManagedAgent(f, { agentId: 'nano-manager', nodeId: 'node-b' });
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","agent_management"]');
  Object.assign(f.ctx.gateway.nodes.get('node-b')!, { agent_lifecycle_v1: true, agent_deletion_v1: true });
  Object.assign(f.ctx.gateway, { tasks: { freezeAgent() {} }, trajectory: { closeAgent() {} } });
  const request = (key: string, agent_id = 'nano-manager', delete_workspace = false) => {
    const msg = f.ctx.messaging.insertMessage('chat', 'u1', 'user', 'Delete ' + agent_id, [], key, 'completed');
    return f.service.handle(f.principal, 'pa.operation', { ...f.args, action: 'request', operation: 'agent.delete',
      args: { agent_id, delete_workspace }, source_message_id: msg.id, request_key: key });
  };
  const decide = (card: Record<string, any>, decision: 'confirm'|'cancel' = 'confirm') =>
    new PaOperations(f.service).decide(f.ctx.identity.user('u1')!, card.operation_ref, { revision: card.revision, decision });
  await expect(request('self', 'a')).rejects.toMatchObject({ statusCode: 403 });
  await expect(request('shared', 'nano-manager', true)).rejects.toMatchObject({ statusCode: 409 });
  const cancelled = await request('cancel');
  expect((await decide(cancelled, 'cancel')).status).toBe('cancelled');
  const stale = await request('stale');
  f.db.prepare("UPDATE agent_profiles SET profile_version=2 WHERE agent_id='nano-manager'").run();
  expect((await decide(stale)).status).toBe('stale');
  const pending = await request('go');
  expect(pending.status).toBe('pending');
  expect(f.db.prepare('SELECT * FROM agent_deletions').all()).toHaveLength(0);
  expect(f.db.prepare("SELECT desired FROM agent_lifecycle WHERE agent_id='nano-manager'").get()).toMatchObject({ desired: 'enabled' });
  const result = await decide(pending);
  expect(result.status).toBe('unknown');
  await expect(decide(pending)).rejects.toMatchObject({ statusCode: 409 });
  expect(f.db.prepare('SELECT state,workspace_json FROM agent_deletions').all()).toEqual([{ state: 'stopping', workspace_json: null }]);
  expect(f.db.prepare("SELECT desired FROM agent_lifecycle WHERE agent_id='nano-manager'").get()).toMatchObject({ desired: 'disabled' });
});

it('requires approval for an irreversible rewrite on older nodes and allows an explicit addition', async () => {
  const f = setup();
  insertManagedAgent(f, { agentId: 'nano-manager', nodeId: 'node-b' });
  const request = f.ctx.gateway.request;
  f.ctx.gateway.request = async (node, method, args) => {
    if (method === 'node.agent.role.request' && !args.update) return { role: f.roles.get('nano-manager')! };
    return request(node, method, args);
  };
  const update = (content: string) => f.call({ action: 'update_role', target_agent_id: 'nano-manager',
    source_message_id: f.ownerMsg.id, expected_role_version: 'v1', content });
  await expect(update('Entirely different duties')).rejects.toMatchObject({ detail: { code: 'owner_approval_required' } });
  expect(f.roles.get('nano-manager')?.version).toBe('v1');
  expect(await update('Own Nano engineering delivery. Include weekly notes.')).toMatchObject({ status: 'updated' });
});

it('permits explicit collaboration expansion only after approval and prevents replay', async () => {
  const f = setup();
  insertManagedAgent(f, { agentId: 'nano-manager', nodeId: 'node-b', scope: 'owner_only' });
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","agent_management"]');
  const request = { ...f.args, action: 'request', operation: 'agent.update', args: { agent_id: 'nano-manager',
    expected_profile_version: 1, changes: { collaboration_scope: 'team' } }, source_message_id: f.ownerMsg.id, request_key: 'expand' };
  const card = await f.service.handle(f.principal, 'pa.operation', request);
  expect(card.status).toBe('pending');
  const decide = () => new PaOperations(f.service).decide(f.ctx.identity.user('u1')!, card.operation_ref,
    { revision: card.revision, decision: 'confirm' });
  expect((await decide()).status).toBe('completed');
  await expect(decide()).rejects.toMatchObject({ statusCode: 409 });
  expect(f.appliedIntents).toHaveLength(1);
  expect((await f.call({ action: 'get', target_agent_id: 'nano-manager' })).agent.collaboration_scope).toBe('team');
});

import { configurationOperations } from '../src/configuration-assembly.js';

it.each(['applied','rejected'] as const)('reconciles an accepted PA rename after the active turn yields (%s)', async status => {
  const f = setup();
  f.db.prepare("UPDATE agent_profiles SET work_mode='global',features_json=?,tool_allowlist_json=? WHERE agent_id='a'")
    .run(JSON.stringify({ task_graph: false, cron_scheduling: false, proactive_planning: false, intelligent_ui: false }), '["crewden"]');
  const gateway = f.ctx.gateway.request;
  const writes: Record<string,any>[] = [];
  f.ctx.gateway.request = async (node, method, args) => {
    if (method === 'agent.config.apply') {
      writes.push(args);
      return {status:'pending', operation_id:args.operation_id, reason:'waiting_idle'};
    }
    if (method === 'agent.config.operation.status') return {status:'pending',operation_id:args.operation_id,reason:'waiting_idle'};
    return gateway(node,method,args);
  };
  const call = (params: object) => f.service.handle(f.principal, 'pa.operation', {...f.args,...params});
  const profile = await call({action:'query',operation:'pa.profile'});
  const input = {action:'request', operation:'pa.update', request_key:'rename', source_message_id:f.ownerMsg.id,
    args:{expected_profile_version:profile.profile_version,changes:{display_name:'出版助理'}}};
  const first = await call(input);
  expect(first).toMatchObject({status:'unknown',result:{reason:'waiting_idle'}});
  expect(first.impact).toContain('空闲');
  expect((await call(input)).operation_ref).toBe(first.operation_ref);
  const receipt = writes[0]!;
  const reply = {status, operation_id:receipt.operation_id, candidate_fingerprint:receipt.candidate_fingerprint,
    ...(status==='applied'?{agent:receipt.agent}:{error_code:'agent_busy',message:'busy'})};
  const recovered = configurationOperations(f.ctx).recover('a','o1',reply);
  if(status==='applied') await recovered;
  else await expect(recovered).rejects.toBeDefined();
  const finalStatus = status==='applied'?'completed':'failed';
  expect(f.db.prepare('SELECT status FROM pa_delegated_operations WHERE id=?').get(first.operation_ref)).toEqual({status:finalStatus});
  expect(await call({action:'status',operation_ref:first.operation_ref})).toMatchObject({status:finalStatus});
  expect((await call(input)).status).toBe(finalStatus);
  expect(writes).toHaveLength(1);
});

it('requires owner approval when adding Windows shell tool pwsh to tool_allowlist', () => {
  expect(sensitiveTools.has('pwsh')).toBe(true);
  const f = setup();
  insertManagedAgent(f, { agentId: 'win-helper', scope: 'owner_only', tools: ['read'], features: {} });
  const profile = f.db.prepare('SELECT * FROM agent_profiles WHERE agent_id=?').get('win-helper') as Parameters<typeof managementNeedsApproval>[0];
  expect(managementNeedsApproval(profile, { tool_allowlist: ['read', 'pwsh'] })).toBe(true);
  expect(managementNeedsApproval({ ...profile, tool_allowlist_json: JSON.stringify(['read', 'pwsh']) }, { tool_allowlist: ['read', 'pwsh'] })).toBe(false);
});
