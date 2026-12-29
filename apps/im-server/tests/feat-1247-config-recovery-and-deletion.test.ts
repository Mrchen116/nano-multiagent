import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixture, connectFixtureGateway } from './control-fixture.js';
import { registerControlRoutes } from '../src/control-routes.js';
import { Gateway } from '../src/gateway.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';
import { PersonalAgents, registerPersonalAgentRoutes } from '../src/personal-agent.js';
import { registerConversationActions } from '../src/conversation-actions.js';
import { diffPendingConfigKeys } from '../src/control.js';

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function setup() {
  const f = fixture();
  f.ctx.messaging = new Messaging(f.ctx);
  f.ctx.personal = new PersonalAgents(f.ctx);
  const connection = connectFixtureGateway(f);
  const frames: Array<{ type: string; payload: Record<string, unknown> }> = [];
  connection.socket = {
    readyState: 1,
    bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
    close: vi.fn(),
  } as any;
  f.ctx.gateway = new Gateway(f.ctx);

  const handlers: Record<string, (payload: Record<string, unknown>) => unknown> = {
    'agent.deletion.preview': () => ({
      workspace: { path: 'C:\\Users\\alice\\.nanoassistant\\connections\\new-hash\\workspaces\\a', witness: 'w-a' },
    }),
    'agent.config.get': () => ({
      agent: {
        agent_id: 'a',
        display_name: 'Agent',
        workspace_root: 'c:/users/alice/.nanoassistant/connections/new-hash/workspaces/a',
        default_model: 'gpt-5',
        work_mode: 'global',
        main_runtime: 'dsh',
        execution_mode: 'super',
      },
    }),
    'agent.capabilities.resolve': () => ({
      capabilities: {
        models: ['gpt-5'],
        platform_default_model: 'gpt-5',
        tools: [],
        skills: [],
        features: [
          {
            key: 'computer_use',
            default_on: false,
            available: true,
            label_i18n: 'feature.computer_use.label',
            help_i18n: 'feature.computer_use.help',
          },
        ],
      },
    }),
  };

  vi.spyOn(f.ctx.gateway, 'request').mockImplementation(async (_nodeId: string, type: string, payload: unknown) => {
    if (handlers[type]) return handlers[type]((payload ?? {}) as Record<string, unknown>) as any;
    return {} as any;
  });

  f.ctx.gateway.register(connection, {
    node_id: 'n',
    agents: ['a'],
    capabilities: { agent_lifecycle_v1: true, agent_deletion_v1: true, pa_deletion_v1: true },
  });
  f.db
    .prepare(
      "UPDATE agent_profiles SET display_name='Agent', default_model='gpt-5', workspace_root='C:\\Users\\alice\\.nanoassistant\\connections\\new-hash\\workspaces\\a', workspace_is_default=NULL, profile_version=3 WHERE agent_id='a'",
    )
    .run();

  const app = Fastify();
  apps.push(app);
  registerControlRoutes(app, f.ctx);
  registerMessagingRoutes(app, f.ctx);
  registerConversationActions(app, f.ctx);
  registerPersonalAgentRoutes(app, f.ctx);

  const reportLifecycle = (agentId: string, revision: number, observed: string, errorDetail?: string) =>
    f.ctx.gateway.handle(connection, 'agent.lifecycle.report', {
      node_id: 'n',
      agent_id: agentId,
      revision,
      observed,
      process_instance_id: 'proc-1',
      ...(errorDetail ? { error_detail: errorDetail } : {}),
    });

  return { ...f, app, frames, connection, handlers, reportLifecycle };
}

describe('feat-1247 IM pending config convergence, safe direct delete, two-stage deletion & changedKeys', () => {
  it('converges migrated gateway_applied create op via live workspace match without clobbering existing profile', async () => {
    const f = setup();
    const now = new Date().toISOString();
    const oldCandidate = {
      agent_id: 'a',
      display_name: 'Agent',
      workspace_root: 'C:\\Users\\alice\\.nanoassistant\\connections\\old-hash\\workspaces\\a',
      workspace_is_default: true,
      default_model: 'old-stale-model',
      model_fallbacks: [],
      collaboration_scope: 'team',
      work_mode: 'global',
      skills: ['stale-skill'],
      skills_selection_mode: 'explicit_denylist',
      tool_allowlist: [],
      features: {},
    };
    const oldResult = {
      operation_id: 'op-old-create',
      candidate_fingerprint: 'fp-old',
      status: 'applied',
      agent: oldCandidate,
    };
    f.db
      .prepare(
        `INSERT INTO agent_config_operations(operation_id,agent_id,owner_id,node_id,operation_kind,candidate_fingerprint,expected_profile_version,candidate_json,previous_candidate_json,status,gateway_result_json,created_at,updated_at)
         VALUES('op-old-create','a','o1','n','create','fp-old',NULL,?,NULL,'gateway_applied',?,?,?)`,
      )
      .run(JSON.stringify(oldCandidate), JSON.stringify(oldResult), now, now);

    const res = await f.app.inject({ method: 'GET', url: '/im/v1/agents/a/deletion', headers: { 'x-user': 'u1' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().eligible).toBe(true);
    const op = f.db.prepare('SELECT status FROM agent_config_operations WHERE operation_id=?').get('op-old-create') as {
      status: string;
    };
    expect(op.status).toBe('committed');
    const profile = f.db
      .prepare('SELECT workspace_root, default_model, profile_version FROM agent_profiles WHERE agent_id=?')
      .get('a') as {
      workspace_root: string;
      default_model: string;
      profile_version: number;
    };
    expect(profile.workspace_root).toContain('new-hash');
    expect(profile.default_model).toBe('gpt-5');
    expect(profile.profile_version).toBe(3);
  });

  it('allows direct delete without repairing safe pending apply config', async () => {
    const f = setup();
    f.handlers['agent.config.operation.status'] = () => ({ operation_id: 'op-apply-pending', status: 'pending', reason: 'waiting_idle' });
    const now = new Date().toISOString();
    const candidate = { agent_id: 'a', display_name: 'Agent', default_model: 'gpt-5' };
    f.db
      .prepare(
        `INSERT INTO agent_config_operations(operation_id,agent_id,owner_id,node_id,operation_kind,candidate_fingerprint,expected_profile_version,candidate_json,previous_candidate_json,status,gateway_result_json,created_at,updated_at)
         VALUES('op-apply-pending','a','o1','n','apply','fp-1',3,?,?,'pending',?,?,?)`,
      )
      .run(JSON.stringify(candidate), JSON.stringify(candidate), JSON.stringify({ status: 'pending', reason: 'waiting_idle' }), now, now);

    const preview = await f.app.inject({ method: 'GET', url: '/im/v1/agents/a/deletion', headers: { 'x-user': 'u1' } });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().eligible).toBe(true);
    expect(preview.json().has_pending_config).toBe(true);

    const del = await f.app.inject({
      method: 'POST',
      url: '/im/v1/agents/a/deletion',
      headers: { 'x-user': 'u1' },
      payload: { request_id: 'del-direct-1', expected_revision: 1, expected_profile_version: 3 },
    });
    expect(del.statusCode).toBe(202);
    const superseded = f.db
      .prepare('SELECT status, error_code FROM agent_config_operations WHERE operation_id=?')
      .get('op-apply-pending') as { status: string; error_code: string };
    expect(superseded).toEqual({ status: 'rejected', error_code: 'agent_deletion_requested' });
  });

  it('pre-blocks unsafe pending create with agent_configuration_pending_unsafe instead of 409 on confirm', async () => {
    const f = setup();
    f.handlers['agent.config.operation.status'] = () => ({ operation_id: 'op-seed', status: 'pending', reason: 'applying' });
    f.handlers['agent.config.apply'] = () => ({ operation_id: 'op-seed', status: 'pending', reason: 'applying' });
    const now = new Date().toISOString();
    f.db.prepare("UPDATE agent_profiles SET registration_seed=1, pending_create_operation_id='op-seed' WHERE agent_id='a'").run();
    f.db
      .prepare(
        `INSERT INTO agent_config_operations(operation_id,agent_id,owner_id,node_id,operation_kind,candidate_fingerprint,expected_profile_version,candidate_json,previous_candidate_json,status,gateway_result_json,created_at,updated_at)
         VALUES('op-seed','a','o1','n','create','fp-seed',NULL,'{}',NULL,'pending',?,?,?)`,
      )
      .run(JSON.stringify({ status: 'pending', reason: 'applying' }), now, now);

    const preview = await f.app.inject({ method: 'GET', url: '/im/v1/agents/a/deletion', headers: { 'x-user': 'u1' } });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().eligible).toBe(false);
    expect(preview.json().reason).toBe('agent_configuration_pending_unsafe');
  });

  it('supports pre-purge failure auto-restore + dismissDeletion, and orphan_incomplete retry skipping stopping', async () => {
    const f = setup();
    const post = await f.app.inject({
      method: 'POST',
      url: '/im/v1/agents/a/deletion',
      headers: { 'x-user': 'u1' },
      payload: { request_id: 'del-pre-purge', expected_revision: 1, expected_profile_version: 3 },
    });
    const opId = post.json().operation.operation_id;
    await f.reportLifecycle('a', 2, 'disabled');
    await f.ctx.gateway.handle(f.connection, 'agent.deletion.report', {
      node_id: 'n',
      agent_id: 'a',
      operation_id: opId,
      state: 'failed',
      purged: false,
      failure_stage: 'plan',
      error_detail: 'Plan validation failed',
    });

    const afterFail = await f.app.inject({ method: 'GET', url: '/im/v1/agents/a/deletion', headers: { 'x-user': 'u1' } });
    expect(afterFail.json().eligible).toBe(true);
    expect(afterFail.json().operation).toMatchObject({ state: 'failed', purged: false, failure_stage: 'plan' });
    expect(f.db.prepare('SELECT desired, observed FROM agent_lifecycle WHERE agent_id=?').get('a')).toEqual({
      desired: 'enabled',
      observed: 'enabling',
    });

    const dismissed = await f.app.inject({ method: 'DELETE', url: '/im/v1/agents/a/deletion', headers: { 'x-user': 'u1' } });
    expect(dismissed.statusCode).toBe(200);
    expect(dismissed.json().operation).toBeUndefined();

    // Orphan incomplete (purged=1) preserves workspace, rejects dismiss, and retries directly without stopping
    await f.ctx.gateway.handle(f.connection, 'agent.deletion.orphan_incomplete', {
      node_id: 'n',
      agent_id: 'a',
      operation_id: 'op-orphan-half',
      revision: 9,
      workspace: { path: 'C:\\ws\\a', witness: 'w-orphan' },
      error_detail: 'EPERM locked',
    });
    const dismissBlocked = await f.app.inject({ method: 'DELETE', url: '/im/v1/agents/a/deletion', headers: { 'x-user': 'u1' } });
    expect(dismissBlocked.statusCode).toBe(409);

    f.frames.length = 0;
    const retryOrphan = await f.app.inject({
      method: 'POST',
      url: '/im/v1/agents/a/deletion/retry',
      headers: { 'x-user': 'u1' },
      payload: { operation_id: 'op-orphan-half' },
    });
    expect(retryOrphan.statusCode).toBe(202);
    expect(retryOrphan.json().operation.state).toBe('waiting_node');
    expect(f.frames).toContainEqual(
      expect.objectContaining({
        type: 'agent.deletion.apply',
        payload: expect.objectContaining({
          agent_id: 'a',
          operation_id: 'op-orphan-half',
          revision: 9,
          workspace: { path: 'C:\\ws\\a', witness: 'w-orphan' },
        }),
      }),
    );
  });

  it('prioritizes main_runtime and omits incidental plugin_management removal in diffPendingConfigKeys', () => {
    const prev = JSON.stringify({
      main_runtime: 'dsh',
      default_model: 'gpt-5',
      features: { plugin_management: true, dreaming: true },
    });
    const next = JSON.stringify({
      main_runtime: 'codex',
      default_model: 'o3',
      features: { plugin_management: false, dreaming: true },
    });
    const keys = diffPendingConfigKeys(prev, next);
    expect(keys[0]).toBe('main_runtime');
    expect(keys).not.toContain('feature:plugin_management');
  });

  it('fetches live_capabilities on cold cache even when pending_operation exists', async () => {
    const f = setup();
    f.handlers['agent.config.operation.status'] = () => ({ operation_id: 'op-cold', status: 'pending', reason: 'waiting_idle' });
    const now = new Date().toISOString();
    const candidate = { agent_id: 'a', display_name: 'Agent', default_model: 'gpt-5' };
    f.db
      .prepare(
        `INSERT INTO agent_config_operations(operation_id,agent_id,owner_id,node_id,operation_kind,candidate_fingerprint,expected_profile_version,candidate_json,previous_candidate_json,status,gateway_result_json,created_at,updated_at)
         VALUES('op-cold','a','o1','n','apply','fp-cold',3,?,?,'pending',?,?,?)`,
      )
      .run(JSON.stringify(candidate), JSON.stringify(candidate), JSON.stringify({ status: 'pending', reason: 'waiting_idle' }), now, now);

    const res = await f.app.inject({ method: 'GET', url: '/im/v1/agents/a/settings', headers: { 'x-user': 'u1' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().pending_operation?.operation_id).toBe('op-cold');
    expect(res.json().live_capabilities?.features?.some((ft: { key: string }) => ft.key === 'computer_use')).toBe(true);
  });

  it('pre-purge POST /deletion/retry enforces preview when pending config exists and preserves pending op on unsafe preview (F-04)', async () => {
    const f = setup();
    const now = new Date().toISOString();
    const candidate = { agent_id: 'a', display_name: 'Agent', default_model: 'gpt-5' };
    f.db.prepare(
      `INSERT INTO agent_deletions(agent_id,operation_id,request_id,owner_id,node_id,node_epoch,revision,profile_version,workspace_json,state,error_detail,purged,failure_stage,auto_stopped)
       VALUES('a','op-retry-pre','req-retry-pre','o1','n',1,1,3,NULL,'failed','plan check failed',0,'plan',0)`,
    ).run();
    f.db.prepare(
      `INSERT INTO agent_config_operations(operation_id,agent_id,owner_id,node_id,operation_kind,candidate_fingerprint,expected_profile_version,candidate_json,previous_candidate_json,status,gateway_result_json,created_at,updated_at)
       VALUES('op-pend-retry','a','o1','n','apply','fp-r',3,?,?,'pending',?,?,?)`,
    ).run(JSON.stringify(candidate), JSON.stringify(candidate), JSON.stringify({ status: 'pending', reason: 'waiting_idle' }), now, now);

    // Preview failure must reject with 409 agent_configuration_pending_unsafe without cancelling the pending config op
    let previewCalls = 0;
    f.handlers['agent.deletion.preview'] = () => {
      previewCalls += 1;
      if (previewCalls === 1) throw new Error('preview unavailable');
      return { workspace: null };
    };
    const blocked = await f.app.inject({
      method: 'POST',
      url: '/im/v1/agents/a/deletion/retry',
      headers: { 'x-user': 'u1' },
      payload: { operation_id: 'op-retry-pre' },
    });
    expect(blocked.statusCode).toBe(409);
    expect(JSON.stringify(blocked.json())).toContain('agent_configuration_pending_unsafe');
    expect(f.db.prepare("SELECT status FROM agent_config_operations WHERE operation_id='op-pend-retry'").get()).toEqual({ status: 'pending' });

    // Once preview succeeds, retry safely supersedes the pending config op and starts deletion
    const retried = await f.app.inject({
      method: 'POST',
      url: '/im/v1/agents/a/deletion/retry',
      headers: { 'x-user': 'u1' },
      payload: { operation_id: 'op-retry-pre' },
    });
    expect(retried.statusCode).toBe(202);
    expect(previewCalls).toBe(2);
    expect(f.db.prepare("SELECT status FROM agent_config_operations WHERE operation_id='op-pend-retry'").get()).toEqual({ status: 'rejected' });
  });
});
