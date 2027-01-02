import { PaOperations } from '../src/pa-operations.js';
import { checkGatewayReply } from '@nano/product-contracts/im-chat-http';
import { expect, it } from 'vitest';
import { connectFixtureGateway } from './control-fixture.js';
import { personalFixture } from './personal-fixture.js';

function insertManagedAgent(
  f: ReturnType<typeof personalFixture>,
  opts: { agentId: string; nodeId?: string; displayName?: string; workMode?: 'global' | 'single_thread'; lifecycleDesired?: 'enabled' | 'disabled' },
) {
  const now = new Date().toISOString();
  f.db.prepare(`INSERT INTO agent_profiles(
    agent_id,owner_id,space_id,node_id,display_name,description,collaboration_scope,
    default_model,reasoning_effort,approval_mode,work_mode,worker_policy_json,
    workspace_root,workspace_is_default,profile_version,created_at,updated_at,
    heartbeat_json,skills_json,skills_selection_mode,tool_allowlist_json,model_fallbacks_json,features_json,is_stale
  ) VALUES(?,'o1','company:default',?,?,'Managed helper','team','gpt-5','medium','codex',?,null,?,0,1,?,?,null,'[]','explicit_denylist','[]','[]','{}',0)`).run(
    opts.agentId, opts.nodeId ?? 'node-b', opts.displayName ?? opts.agentId, opts.workMode ?? 'global', `/repos/${opts.agentId}`, now, now,
  );
  f.db.prepare("INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at) VALUES(?,?,?,'o1',?)").run(
    `u_${opts.agentId}`, `agent:${opts.agentId}`, opts.displayName ?? opts.agentId, now,
  );
  if (opts.lifecycleDesired === 'disabled') {
    f.db.prepare("UPDATE agent_lifecycle SET desired='disabled' WHERE agent_id=?").run(opts.agentId);
  }
}

function setup() {
  const f = personalFixture();
  connectFixtureGateway(f);
  f.ctx.gateway.tasks = { freezeAgent: () => {} } as any;
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run(JSON.stringify(['task_graph', 'agent_creation', 'agent_management']));
  f.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,alias,status) VALUES('node-b','o1','macbook','Work MacBook','online')").run();
  f.db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node-b','o1',1)").run();
  const baseConn = f.ctx.gateway.nodes.get('n')!;
  f.ctx.gateway.nodes.set('node-b', { ...baseConn, node_id: 'node-b' });
  const ownerMsg = f.ctx.messaging.insertMessage('chat', 'u1', 'user', 'Manage my agents.', [], 'owner-lc-msg', 'completed');
  const call = async (extra: Record<string, unknown>) => {
    const args = { ...f.args, ...extra };
    const result = await f.service.handle(f.principal, 'pa.agent.management', args);
    checkGatewayReply('pa.agent.management', { type: 'pa.agent.management.result', payload: { ok: true, result } }, args);
    return result;
  };
  return { ...f, call, ownerMsg };
}

it('exposes lifecycle_observed on list, full lifecycle on get, and handles set_enabled transitions, offline pending_confirmation, retry_stop, and unchanged', async () => {
  const f = setup();
  insertManagedAgent(f, { agentId: 'worker-bot', nodeId: 'node-b', displayName: 'Worker Bot' });
  f.db.prepare("UPDATE agent_lifecycle SET observed='enabled', applied_revision=1 WHERE agent_id='worker-bot'").run();

  const listed = await f.call({ action: 'list' });
  expect(listed.agents[0]).toMatchObject({ agent_id: 'worker-bot', lifecycle_desired: 'enabled', lifecycle_observed: 'enabled' });

  const got = await f.call({ action: 'get', target_agent_id: 'worker-bot' });
  expect(got.lifecycle).toMatchObject({ desired: 'enabled', observed: 'enabled', revision: 1, applied_revision: 1, error_code: null });

  const unchanged = await f.call({
    action: 'set_enabled', target_agent_id: 'worker-bot', source_message_id: f.ownerMsg.id,
    enabled: true, expected_lifecycle_revision: 1, lifecycle_request_id: 'req-noop',
  });
  expect(unchanged).toMatchObject({ status: 'unchanged', lifecycle: { desired: 'enabled', observed: 'enabled', revision: 1 } });

  await expect(f.call({ action: 'set_enabled', target_agent_id: 'worker-bot', source_message_id: f.ownerMsg.id, enabled: true, retry_stop: true }))
    .rejects.toMatchObject({ statusCode: 422, detail: { code: 'invalid_lifecycle_change' } });
  await expect(f.call({ action: 'set_enabled', target_agent_id: 'worker-bot', source_message_id: f.ownerMsg.id, retry_stop: true }))
    .rejects.toMatchObject({ statusCode: 409, detail: { code: 'retry_stop_not_applicable' } });

  f.ctx.gateway.nodes.delete('node-b');
  const disabled = await f.call({
    action: 'set_enabled', target_agent_id: 'worker-bot', source_message_id: f.ownerMsg.id,
    enabled: false, expected_lifecycle_revision: 1, lifecycle_request_id: 'req-disable-1',
  });
  expect(disabled).toMatchObject({ status: 'pending_confirmation', lifecycle: { desired: 'disabled', observed: 'stopping', revision: 2, applied_revision: 1 } });
  expect((f.db.prepare('SELECT actor_user_id FROM agent_lifecycle WHERE agent_id=?').get('worker-bot') as any).actor_user_id).toBe('u1');

  await expect(f.call({
    action: 'set_enabled', target_agent_id: 'worker-bot', source_message_id: f.ownerMsg.id,
    enabled: true, expected_lifecycle_revision: 2, lifecycle_request_id: 'req-enable-early',
  })).rejects.toMatchObject({ statusCode: 409, detail: 'stop_not_confirmed' });

  f.db.prepare("UPDATE agent_lifecycle SET observed='stop_unconfirmed', error_code='stop_timeout' WHERE agent_id='worker-bot'").run();
  const retried = await f.call({ action: 'set_enabled', target_agent_id: 'worker-bot', source_message_id: f.ownerMsg.id, retry_stop: true, lifecycle_request_id: 'req-retry-stop' });
  expect(retried).toMatchObject({ status: 'pending_confirmation', lifecycle: { desired: 'disabled', observed: 'stopping', revision: 2 } });

  f.db.prepare("UPDATE agent_lifecycle SET observed='disabled', applied_revision=2 WHERE agent_id='worker-bot'").run();
  expect((await f.call({
    action: 'set_enabled', target_agent_id: 'worker-bot', source_message_id: f.ownerMsg.id,
    enabled: false, expected_lifecycle_revision: 1, lifecycle_request_id: 'req-disable-1',
  })).status).toBe('applied');

  const reenabled = await f.call({
    action: 'set_enabled', target_agent_id: 'worker-bot', source_message_id: f.ownerMsg.id,
    enabled: true, expected_lifecycle_revision: 2, lifecycle_request_id: 'req-enable-2',
  });
  expect(reenabled).toMatchObject({ status: 'pending_confirmation', lifecycle: { desired: 'enabled', observed: 'enabling', revision: 3 } });

  await expect(f.call({
    action: 'set_enabled', target_agent_id: 'worker-bot', source_message_id: f.ownerMsg.id,
    enabled: false, expected_lifecycle_revision: 2, lifecycle_request_id: 'req-stale',
  })).rejects.toMatchObject({ statusCode: 409, detail: { code: 'revision_conflict', current_revision: 3 } });

  await expect(f.call({
    action: 'set_enabled', target_agent_id: 'a', source_message_id: f.ownerMsg.id,
    enabled: false, expected_lifecycle_revision: 1,
  })).rejects.toMatchObject({ statusCode: 403, detail: { code: 'personal_agent_self_managed_in_settings' } });
});

it('handles agent_management(reconnect) verification, unsupported normalization, force_unverified boundaries, busy/error mappings, and guards', async () => {
  const f = setup();
  insertManagedAgent(f, { agentId: 'global-bot', nodeId: 'node-b', workMode: 'global' });
  insertManagedAgent(f, { agentId: 'st-bot', nodeId: 'node-b', workMode: 'single_thread' });
  insertManagedAgent(f, { agentId: 'disabled-bot', nodeId: 'node-b', workMode: 'global', lifecycleDesired: 'disabled' });

  let verifyReply: any = { status: 'verified', ticket: 'secret-ticket-xyz' };
  let reconnectReply: any = { ok: true };
  const reconnectInputs: any[] = [];
  f.ctx.gateway.request = async (_node, method, args) => {
    if (method === 'node.runtime.verify') return verifyReply;
    if (method === 'agent.runtime.reconnect') { reconnectInputs.push(args); return reconnectReply; }
    if (method === 'agent.config.status') return { status: 'pending' };
    return null;
  };

  const ok = await f.call({ action: 'reconnect', target_agent_id: 'global-bot', source_message_id: f.ownerMsg.id });
  expect(ok).toMatchObject({ status: 'reconnected', agent_id: 'global-bot', main_runtime: 'dsh', verification: 'verified' });
  expect(JSON.stringify(ok)).not.toContain('secret-ticket-xyz');

  verifyReply = { status: 'failed', code: 'auth_failed' };
  expect(await f.call({ action: 'reconnect', target_agent_id: 'global-bot', source_message_id: f.ownerMsg.id, force_unverified: true }))
    .toMatchObject({ status: 'verification_failed', verification_code: 'auth_failed', can_force: false });
  expect(reconnectInputs).toHaveLength(1);

  verifyReply = { status: 'unsupported', code: 'connection_failed', ticket: 'unsup-ticket' };
  const uncertainUnsup = await f.call({ action: 'reconnect', target_agent_id: 'global-bot', source_message_id: f.ownerMsg.id });
  expect(uncertainUnsup).toMatchObject({ status: 'verification_uncertain', verification_code: 'unsupported', can_force: true });
  expect(uncertainUnsup.message).toContain('source_message_id');
  await expect(f.call({ action: 'reconnect', target_agent_id: 'global-bot', source_message_id: f.ownerMsg.id, force_unverified: true }))
    .rejects.toMatchObject({ detail: { code: 'owner_approval_required' } });
  expect(reconnectInputs).toHaveLength(1);
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","agent_management"]');
  const request = (source: string) => f.service.handle(f.principal, 'pa.operation', {
    ...f.args, action: 'request', operation: 'agent.reconnect', args: { agent_id: 'global-bot' }, source_message_id: source, request_key: 'force',
  });
  await expect(request(f.ownerMsg.id)).rejects.toMatchObject({ statusCode: 409 });
  const newSource = f.ctx.messaging.insertMessage('chat', 'u1', 'user', 'Retry even without verification.', [], 'force', 'completed');
  const card = await request(newSource.id);
  expect(card.status).toBe('pending');
  expect(reconnectInputs).toHaveLength(1);
  const approved = await new PaOperations(f.service).decide(f.ctx.identity.user('u1')!, card.operation_ref, { revision: card.revision, decision: 'confirm' });
  expect(approved.status).toBe('completed');
  expect(reconnectInputs).toHaveLength(2);
  expect(reconnectInputs.at(-1).runtime_verification).toEqual({ ticket: 'unsup-ticket', allow_unverified: true });

  verifyReply = { status: 'timeout', code: 'timeout', ticket: 'timeout-ticket' };
  const uncertainTimeout = await f.call({ action: 'reconnect', target_agent_id: 'global-bot', source_message_id: f.ownerMsg.id });
  expect(uncertainTimeout).toMatchObject({ status: 'verification_uncertain', verification_code: 'timeout', can_force: true });
  expect(uncertainTimeout.message).toContain('source_message_id');

  verifyReply = { status: 'verified', ticket: 't-busy' };
  reconnectReply = { ok: false, message: 'agent_busy' };
  expect(await f.call({ action: 'reconnect', target_agent_id: 'global-bot', source_message_id: f.ownerMsg.id }))
    .toMatchObject({ status: 'busy', code: 'agent_busy' });

  reconnectReply = { ok: false, message: 'runtime_verification_expired' };
  expect(await f.call({ action: 'reconnect', target_agent_id: 'global-bot', source_message_id: f.ownerMsg.id }))
    .toMatchObject({ status: 'failed', code: 'runtime_verification_expired' });

  const ts = new Date().toISOString();
  f.ctx.db.prepare(`INSERT INTO agent_config_operations(
    operation_id,agent_id,owner_id,node_id,operation_kind,status,candidate_json,candidate_fingerprint,created_at,updated_at
  ) VALUES('op-pending','global-bot','o1','node-b','update','pending','{}','fp-pending',?,?)`).run(ts, ts);
  await expect(f.call({ action: 'reconnect', target_agent_id: 'global-bot', source_message_id: f.ownerMsg.id }))
    .rejects.toMatchObject({ statusCode: 409, detail: { code: 'config_operation_pending' } });
  f.ctx.db.prepare("DELETE FROM agent_config_operations WHERE operation_id='op-pending'").run();

  await expect(f.call({ action: 'reconnect', target_agent_id: 'st-bot', source_message_id: f.ownerMsg.id }))
    .rejects.toMatchObject({ statusCode: 409, detail: { code: 'single_thread_reconnect_unsupported' } });
  await expect(f.call({ action: 'reconnect', target_agent_id: 'disabled-bot', source_message_id: f.ownerMsg.id }))
    .rejects.toMatchObject({ statusCode: 409, detail: { code: 'agent_unavailable' } });

  f.ctx.updates = { gate: (id: string) => id === 'node-b', messageWait: () => null } as any;
  await expect(f.call({ action: 'reconnect', target_agent_id: 'global-bot', source_message_id: f.ownerMsg.id }))
    .rejects.toMatchObject({ statusCode: 409, detail: { code: 'node_updating' } });
  f.ctx.updates = undefined;

  f.ctx.gateway.nodes.delete('node-b');
  await expect(f.call({ action: 'reconnect', target_agent_id: 'global-bot', source_message_id: f.ownerMsg.id }))
    .rejects.toMatchObject({ statusCode: 409, detail: { code: 'agent_node_offline' } });
});
