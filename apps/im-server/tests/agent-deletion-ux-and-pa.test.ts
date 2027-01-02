import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixture, connectFixtureGateway } from './control-fixture.js';
import { registerControlRoutes } from '../src/control-routes.js';
import { Gateway } from '../src/gateway.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';
import { PersonalAgents, registerPersonalAgentRoutes } from '../src/personal-agent.js';
import { registerConversationActions } from '../src/conversation-actions.js';

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function setup(options?: { paDeletion?: boolean; lifecycle?: boolean; deletion?: boolean; agents?: string[] }) {
  const f = fixture();
  f.ctx.messaging = new Messaging(f.ctx);
  f.ctx.personal = new PersonalAgents(f.ctx);
  const connection = connectFixtureGateway(f);
  const frames: any[] = [];
  connection.socket = {
    readyState: 1,
    bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
    close: vi.fn(),
  } as any;
  f.ctx.gateway = new Gateway(f.ctx);
  vi.spyOn(f.ctx.gateway, 'request').mockResolvedValue({} as any);
  const caps = {
    agent_lifecycle_v1: options?.lifecycle ?? true,
    agent_deletion_v1: options?.deletion ?? true,
    pa_deletion_v1: options?.paDeletion ?? true,
  };
  f.ctx.gateway.register(connection, { node_id: 'n', agents: options?.agents ?? ['a'], capabilities: caps });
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
  return { ...f, app, frames, connection, reportLifecycle };
}

function seedActivePa(f: ReturnType<typeof setup>, status: 'active' | 'pending' = 'active') {
  f.db
    .prepare(
      "INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at) VALUES('pa','o1','n','My PA','global',datetime('now'),datetime('now'))",
    )
    .run();
  f.db
    .prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('u-pa','agent:pa','My PA','o1',datetime('now'),'active')")
    .run();
  f.db
    .prepare("INSERT INTO conversations(id,title,type,owner_id,config_agent_id,created_at) VALUES('pa-chat','My PA','direct','o1','pa',datetime('now'))")
    .run();
  f.db
    .prepare("INSERT INTO conversation_participants(conversation_id,user_id,is_pinned) VALUES('pa-chat','u1',1),('pa-chat','u-pa',0)")
    .run();
  f.db
    .prepare(
      "INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at) VALUES('b-pa','o1','u1','pa','n',1,'pa-chat','My PA','rk-pa',?,datetime('now'))",
    )
    .run(status);
  f.db.prepare("INSERT INTO pa_binding_scopes(binding_id,collaboration_scope) VALUES('b-pa','team')").run();
  f.db.prepare("INSERT INTO pa_policies(binding_id,revision,excluded_json) VALUES('b-pa',1,'[\"chat\"]')").run();
  f.db.prepare("INSERT OR IGNORE INTO pa_node_residencies(node_id,owner_id) VALUES('n','o1')").run();
  f.db.prepare("INSERT INTO pa_runtime_status(binding_id,node_epoch,available) VALUES('b-pa',1,1)").run();
  f.ctx.gateway.register(f.connection, {
    node_id: 'n',
    agents: ['a', 'pa'],
    capabilities: {
      agent_lifecycle_v1: f.connection.agent_lifecycle_v1,
      agent_deletion_v1: f.connection.agent_deletion_v1,
      pa_deletion_v1: f.connection.pa_deletion_v1,
    },
  });
}

describe('feat-1216 one-step stop-and-delete and PA deletion', () => {
  it('orchestrates stop -> waiting_node -> deleted in one owner confirmation for a running agent', async () => {
    const f = setup();
    await f.reportLifecycle('a', 1, 'enabling');
    await f.reportLifecycle('a', 1, 'enabled');

    const before = await f.app.inject({ method: 'GET', url: '/im/v1/agents/a/deletion', headers: { 'x-user': 'u1' } });
    expect(before.statusCode).toBe(200);
    expect(before.json()).toMatchObject({ eligible: true, requires_stop: true, revision: 1, profile_version: 1 });

    f.frames.length = 0;
    const post = await f.app.inject({
      method: 'POST',
      url: '/im/v1/agents/a/deletion',
      headers: { 'x-user': 'u1' },
      payload: { request_id: 'del-running-1', expected_revision: 1, expected_profile_version: 1 },
    });
    expect(post.statusCode, post.body).toBe(202);
    const opId = post.json().operation.operation_id;
    expect(post.json().operation).toMatchObject({ state: 'stopping', delete_workspace: false });
    expect(f.frames).toContainEqual(
      expect.objectContaining({ type: 'agent.lifecycle.apply', payload: expect.objectContaining({ agent_id: 'a', desired: 'disabled', revision: 2 }) }),
    );
    // Must not send agent.deletion.apply before node confirms stop.
    expect(f.frames.some((frame) => frame.type === 'agent.deletion.apply')).toBe(false);

    f.frames.length = 0;
    await f.reportLifecycle('a', 2, 'disabled');
    expect(f.frames).toContainEqual(
      expect.objectContaining({ type: 'agent.deletion.apply', payload: { agent_id: 'a', operation_id: opId, revision: 2 } }),
    );
    const mid = await f.app.inject({ method: 'GET', url: '/im/v1/agents/a/deletion', headers: { 'x-user': 'u1' } });
    expect(mid.json().operation.state).toBe('waiting_node');

    await f.ctx.gateway.handle(f.connection, 'agent.deletion.report', { node_id: 'n', agent_id: 'a', operation_id: opId, state: 'deleting' });
    await f.ctx.gateway.handle(f.connection, 'agent.deletion.report', { node_id: 'n', agent_id: 'a', operation_id: opId, state: 'deleted' });

    const done = await f.app.inject({ method: 'GET', url: '/im/v1/agents/a/deletion', headers: { 'x-user': 'u1' } });
    expect(done.json().operation.state).toBe('deleted');
  });

  it('surfaces stop failure stage and retries stop then cleanup through the same retry endpoint', async () => {
    const f = setup();
    await f.reportLifecycle('a', 1, 'enabling');
    await f.reportLifecycle('a', 1, 'enabled');

    const post = await f.app.inject({
      method: 'POST',
      url: '/im/v1/agents/a/deletion',
      headers: { 'x-user': 'u1' },
      payload: { request_id: 'del-stop-fail', expected_revision: 1, expected_profile_version: 1 },
    });
    const opId = post.json().operation.operation_id;

    // 1. Stop fails -> non-blocking pre-purge failure (purged=false, failure_stage='stop') and auto-restores lifecycle
    await f.reportLifecycle('a', 2, 'stop_unconfirmed', 'child process busy');
    const stopFailed = await f.app.inject({ method: 'GET', url: '/im/v1/agents/a/deletion', headers: { 'x-user': 'u1' } });
    expect(stopFailed.json().operation).toMatchObject({
      operation_id: opId,
      state: 'failed',
      failure_stage: 'stop',
      purged: false,
      error_detail: 'child process busy',
    });
    expect(f.db.prepare('SELECT desired, observed FROM agent_lifecycle WHERE agent_id=?').get('a')).toEqual({
      desired: 'enabled',
      observed: 'enabling',
    });

    // Retry re-stops cleanly and re-sends agent.lifecycle.apply
    f.frames.length = 0;
    const retryStop = await f.app.inject({
      method: 'POST',
      url: '/im/v1/agents/a/deletion/retry',
      headers: { 'x-user': 'u1' },
      payload: { operation_id: opId },
    });
    expect(retryStop.statusCode).toBe(202);
    expect(retryStop.json().operation.state).toBe('stopping');
    const retryRevision = retryStop.json().revision;
    expect(f.db.prepare('SELECT observed FROM agent_lifecycle WHERE agent_id=?').get('a')).toEqual({ observed: 'stopping' });
    expect(f.frames).toContainEqual(expect.objectContaining({ type: 'agent.lifecycle.apply' }));

    // Stop confirms -> auto dispatches agent.deletion.apply
    f.frames.length = 0;
    await f.reportLifecycle('a', retryRevision, 'disabled');
    expect(f.frames).toContainEqual(expect.objectContaining({ type: 'agent.deletion.apply' }));

    // 2. Cleanup fails -> failure_stage === 'cleanup'
    await f.ctx.gateway.handle(f.connection, 'agent.deletion.report', {
      node_id: 'n',
      agent_id: 'a',
      operation_id: opId,
      state: 'failed',
      error_detail: 'EPERM directory locked',
    });
    const cleanupFailed = await f.app.inject({ method: 'GET', url: '/im/v1/agents/a/deletion', headers: { 'x-user': 'u1' } });
    expect(cleanupFailed.json().operation).toMatchObject({
      state: 'failed',
      failure_stage: 'cleanup',
      error_detail: 'EPERM directory locked',
    });

    // Retry while offline fails cleanly with 409
    f.connection.socket.readyState = 3;
    const retryOffline = await f.app.inject({
      method: 'POST',
      url: '/im/v1/agents/a/deletion/retry',
      headers: { 'x-user': 'u1' },
      payload: { operation_id: opId },
    });
    expect(retryOffline.statusCode).toBe(409);

    // Retry once back online re-dispatches agent.deletion.apply
    f.connection.socket.readyState = 1;
    f.frames.length = 0;
    const retryCleanup = await f.app.inject({
      method: 'POST',
      url: '/im/v1/agents/a/deletion/retry',
      headers: { 'x-user': 'u1' },
      payload: { operation_id: opId },
    });
    expect(retryCleanup.statusCode).toBe(202);
    expect(retryCleanup.json().operation.state).toBe('waiting_node');
    expect(f.frames).toContainEqual(expect.objectContaining({ type: 'agent.deletion.apply' }));
  });

  it('rejects agent:* principals even with matching owner_id and allows deletion when preview times out', async () => {
    const f = setup({ paDeletion: true });
    f.ctx.identity.authenticateRequest = (req: any) => f.ctx.identity.user(String(req.headers['x-user'] ?? 'u1'))!;
    seedActivePa(f, 'active');
    await f.reportLifecycle('a', 1, 'enabled');
    await f.reportLifecycle('pa', 1, 'enabled');

    // Agent account (username starts with agent:) cannot inspect or delete itself or sibling agents.
    for (const target of ['pa', 'a']) {
      const getAsAgent = await f.app.inject({
        method: 'GET',
        url: `/im/v1/agents/${target}/deletion`,
        headers: { 'x-user': 'u-pa' },
      });
      expect(getAsAgent.statusCode).toBe(403);
      expect(getAsAgent.body).toContain('agent_owner_required');

      const postAsAgent = await f.app.inject({
        method: 'POST',
        url: `/im/v1/agents/${target}/deletion`,
        headers: { 'x-user': 'u-pa' },
        payload: { request_id: `agent-self-${target}`, expected_revision: 1, expected_profile_version: 1 },
      });
      expect(postAsAgent.statusCode).toBe(403);
      expect(postAsAgent.body).toContain('agent_owner_required');
    }

    // Preview/capability timeout on an online node does not block GET or POST /deletion.
    vi.spyOn(f.ctx.gateway, 'request').mockRejectedValue(new Error('agent.deletion.preview timed out'));
    const previewDegraded = await f.app.inject({
      method: 'GET',
      url: '/im/v1/agents/a/deletion',
      headers: { 'x-user': 'u1' },
    });
    expect(previewDegraded.statusCode).toBe(200);
    expect(previewDegraded.json()).toMatchObject({ eligible: true, requires_stop: true });

    const submitDegraded = await f.app.inject({
      method: 'POST',
      url: '/im/v1/agents/a/deletion',
      headers: { 'x-user': 'u1' },
      payload: { request_id: 'del-preview-timeout', expected_revision: 1, expected_profile_version: 1 },
    });
    expect(submitDegraded.statusCode, submitDegraded.body).toBe(202);
    expect(submitDegraded.json().operation.state).toBe('stopping');
  });
});
