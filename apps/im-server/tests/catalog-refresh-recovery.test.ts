import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { inspectionTimeouts } from '@nano/product-contracts';
import { reportAgentDeletion } from '../src/agent-deletion.js';
import { catalogReads } from '../src/catalog-reads.js';
import { registerControlRoutes } from '../src/control-routes.js';
import { Gateway, type Connection } from '../src/gateway.js';
import { Messaging } from '../src/messaging.js';
import { NodeRpc } from '../src/node-rpc.js';
import { connectFixtureGateway, fixture } from './control-fixture.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function makeGatewayFixture() {
  const f = fixture();
  const { ctx, db } = f;
  db.prepare(
    "INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('o1','owner-binding','Owner','o1',datetime('now'),'active')",
  ).run();
  db.prepare("INSERT OR IGNORE INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('n','o1',1)").run();
  ctx.messaging = new Messaging(ctx);
  const gateway = new Gateway(ctx);
  ctx.gateway = gateway;
  const makeConnection = (managedWindows = false): Connection =>
    ({
      node_id: 'n',
      owner_id: 'o1',
      node_epoch: 1,
      managedWindows,
      token: 'tok',
      lastSeen: Date.now(),
      socket: { readyState: 1, close: vi.fn(), send: vi.fn() } as any,
    }) as Connection;
  return { ...f, gateway, makeConnection };
}

const flush = async () => {
  await new Promise<void>((r) => setImmediate(r));
  await new Promise<void>((r) => setImmediate(r));
};

it('lets 3s/8s automatic retries penetrate negative cache and allows ?refresh=1 to bypass cooldown and clear modelSlots across all catalog routes', async () => {
  vi.useFakeTimers();
  const f = fixture();
  connectFixtureGateway(f);
  const app = Fastify();
  registerControlRoutes(app, f.ctx);
  await app.ready();

  let agentCalls = 0;
  let nodeCalls = 0;
  let modelCalls = 0;
  let failMode = true;
  vi.spyOn(f.ctx.gateway, 'request').mockImplementation(async (_node, method) => {
    if (method === 'agent.capabilities.resolve') {
      agentCalls += 1;
      if (failMode) throw Object.assign(new Error('timeout'), { statusCode: 504, code: 'catalog_timeout' });
      return { capabilities: { models: [{ name: `agent-m-${agentCalls}` }], skills: [], tools: [] } } as any;
    }
    if (method === 'node.capabilities.resolve') {
      nodeCalls += 1;
      if (failMode) throw Object.assign(new Error('timeout'), { statusCode: 504, code: 'catalog_timeout' });
      return { capabilities: { models: [{ name: `node-m-${nodeCalls}` }], skills: [], tools: [] } } as any;
    }
    if (method === 'node.models.catalog') {
      modelCalls += 1;
      return { platform_default_model: `live-m-${modelCalls}`, models: [{ name: `live-m-${modelCalls}` }] } as any;
    }
    return {} as any;
  });

  try {
    // 1) Initial /settings failure writes 2s cooldown; fallback populates modelSlots with live-m-1.
    const r1 = await app.inject('/im/v1/agents/a/settings');
    expect(r1.statusCode).toBe(200);
    expect(r1.json().display.error?.code).toBe('timeout');
    expect(r1.json().live_models?.platform_default_model).toBe('live-m-1');
    expect(agentCalls).toBe(1);
    expect(modelCalls).toBe(1);

    // 2) Client auto-retry #1 at +3s penetrates the 2s cooldown -> triggers 2nd attempt (4s cooldown).
    await vi.advanceTimersByTimeAsync(3_000);
    const r2 = await app.inject('/im/v1/agents/a/settings');
    expect(r2.json().display.error?.code).toBe('timeout');
    expect(agentCalls).toBe(2);

    // 3) Immediate manual retry with ?refresh=1 bypasses the active 4s cooldown AND clears modelSlots.
    failMode = false;
    const r3 = await app.inject('/im/v1/agents/a/settings?refresh=1');
    expect(r3.statusCode).toBe(200);
    expect(r3.json().ready).toBe(true);
    expect(r3.json().live_capabilities.models).toMatchObject([{ name: 'agent-m-3' }]);
    expect(agentCalls).toBe(3);

    // Verify ?refresh=1 also clears modelSlots for view=models.
    const rModels = await app.inject('/im/v1/agents/a/settings?view=models&refresh=1');
    expect(rModels.statusCode).toBe(200);
    expect(rModels.json().live_models?.platform_default_model).toBe('live-m-2');
    expect(modelCalls).toBe(2);

    // 4) /nodes/:id/capabilities?refresh=1 and /agents/:id/capabilities?refresh=1 bypass active negative cache.
    failMode = true;
    expect((await app.inject('/im/v1/nodes/n/capabilities')).statusCode).toBe(504);
    expect(nodeCalls).toBe(1);
    failMode = false;
    expect((await app.inject('/im/v1/nodes/n/capabilities')).statusCode).toBe(504);
    expect(nodeCalls).toBe(1);
    const refreshedNode = await app.inject('/im/v1/nodes/n/capabilities?refresh=1');
    expect(refreshedNode.statusCode).toBe(200);
    expect(refreshedNode.json().models).toMatchObject([{ name: 'node-m-2' }]);
    expect(nodeCalls).toBe(2);

    catalogReads(f.ctx).invalidateNode('n');
    failMode = true;
    expect((await app.inject('/im/v1/agents/a/capabilities')).statusCode).toBe(504);
    failMode = false;
    expect((await app.inject('/im/v1/agents/a/capabilities')).statusCode).toBe(504);
    const refreshedAgentCap = await app.inject('/im/v1/agents/a/capabilities?refresh=1');
    expect(refreshedAgentCap.statusCode).toBe(200);
    expect(refreshedAgentCap.json().models).toMatchObject([{ name: `agent-m-${agentCalls}` }]);
  } finally {
    await app.close();
  }
});

it('invalidates cache on boot_id restart, offline capabilities_revision bump, legacy register, and managedWindows mismatch, while keeping online capabilities_revision in sync', async () => {
  const { ctx, gateway, makeConnection } = makeGatewayFixture();
  const app = Fastify();
  registerControlRoutes(app, ctx);
  await app.ready();

  let resolveCount = 0;
  gateway.request = (async (_node: string, method: string) => {
    if (method === 'agent.capabilities.resolve') {
      resolveCount += 1;
      return { capabilities: { models: [{ name: `m-${resolveCount}` }], skills: [], tools: [] } };
    }
    return {};
  }) as typeof gateway.request;

  try {
    const c1 = makeConnection(false);
    await (gateway as any).handleFrame(c1, 'node.register', {
      node_id: 'n', agents: ['a'], model_revision: 'rev-1', boot_id: 'boot-1', capabilities_revision: 0, version: '1.0.0',
      capabilities: { model_setup: true },
    });
    expect((await app.inject('/im/v1/agents/a/settings')).statusCode).toBe(200);
    expect(resolveCount).toBe(1);

    // Online agent-scoped capabilities.changed advances capabilities_revision to 1; subsequent reconnect with 1 keeps refreshed cache.
    await (gateway as any).handleFrame(c1, 'node.capabilities.changed', {
      node_id: 'n', agent_id: 'a', capabilities_revision: 1,
    });
    expect((await app.inject('/im/v1/agents/a/settings')).statusCode).toBe(200);
    expect(resolveCount).toBe(2);
    await (gateway as any).handleFrame(makeConnection(false), 'node.register', {
      node_id: 'n', agents: ['a'], model_revision: 'rev-1', boot_id: 'boot-1', capabilities_revision: 1, version: '1.0.0',
      capabilities: { model_setup: true },
    });
    expect((await app.inject('/im/v1/agents/a/settings')).statusCode).toBe(200);
    expect(resolveCount).toBe(2);

    // Offline non-LLM change bumps capabilities_revision to 2 -> reconnect immediately invalidates.
    await (gateway as any).handleFrame(makeConnection(false), 'node.register', {
      node_id: 'n', agents: ['a'], model_revision: 'rev-1', boot_id: 'boot-1', capabilities_revision: 2, version: '1.0.0',
      capabilities: { model_setup: true },
    });
    expect((await app.inject('/im/v1/agents/a/settings')).statusCode).toBe(200);
    expect(resolveCount).toBe(3);

    // Node process restart changes boot_id even with identical model_revision and capabilities_revision -> invalidates.
    await (gateway as any).handleFrame(makeConnection(false), 'node.register', {
      node_id: 'n', agents: ['a'], model_revision: 'rev-1', boot_id: 'boot-2', capabilities_revision: 0, version: '1.0.0',
      capabilities: { model_setup: true },
    });
    expect((await app.inject('/im/v1/agents/a/settings')).statusCode).toBe(200);
    expect(resolveCount).toBe(4);

    // Legacy node omitting boot_id conservatively invalidates cache without triggering background storm.
    await (gateway as any).handleFrame(makeConnection(false), 'node.register', {
      node_id: 'n', agents: ['a'], model_revision: 'rev-1', version: '1.0.0', capabilities: { model_setup: true },
    });
    expect((await app.inject('/im/v1/agents/a/settings')).statusCode).toBe(200);
    expect(resolveCount).toBe(5);

    // sameModelsBinding rejects managedWindows changes across reconnects.
    const reads = catalogReads(ctx);
    const posixConn = { owner_id: 'o1', node_epoch: 1, managedWindows: false };
    const winConn = { owner_id: 'o1', node_epoch: 1, managedWindows: true };
    reads.recordModels('n', posixConn, { platform_default_model: 'm-posix', models: [] });
    expect(reads.peekModels('n', posixConn)?.platform_default_model).toBe('m-posix');
    expect(reads.peekModels('n', winConn)).toBeUndefined();
  } finally {
    await app.close();
  }
});

it('still prewarms onboarding catalog when agent_profiles only contains is_stale=1 rows', async () => {
  const { db, gateway, makeConnection } = makeGatewayFixture();
  db.prepare("UPDATE agent_profiles SET is_stale=1, staled_at=datetime('now') WHERE node_id='n'").run();

  let nodeResolveCalls = 0;
  gateway.request = (async (_node: string, method: string) => {
    if (method === 'node.capabilities.resolve') {
      nodeResolveCalls += 1;
      return { capabilities: { models: [], skills: [], tools: [] } };
    }
    return {};
  }) as typeof gateway.request;

  await (gateway as any).handleFrame(makeConnection(), 'node.register', {
    node_id: 'n', agents: [], model_revision: 'rev-1', boot_id: 'boot-1', capabilities_revision: 0, version: '1.0.0',
    capabilities: { model_setup: true },
  });
  await flush();
  expect(nodeResolveCalls).toBe(1);
});

it('invalidates only the deleted agent catalog cache when reportAgentDeletion converges to deleted', async () => {
  const { ctx, db, makeConnection } = makeGatewayFixture();
  const conn = makeConnection();
  db.prepare(
    "INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,created_at,updated_at,space_id) VALUES('b','o1','n','B','/tmp/workspace-b',datetime('now'),datetime('now'),'space-1')",
  ).run();
  db.prepare(
    "INSERT INTO agent_deletions(agent_id,operation_id,request_id,owner_id,node_id,node_epoch,revision,profile_version,state) VALUES('a','del-1','req-1','o1','n',1,1,1,'deleting')",
  ).run();

  const reads = catalogReads(ctx);
  const scopeA = { owner_id: 'o1', node_id: 'n', agent_id: 'a', node_epoch: 1, workspace_root: '/tmp/workspace', profile_version: 1, connection: conn };
  const scopeB = { owner_id: 'o1', node_id: 'n', agent_id: 'b', node_epoch: 1, workspace_root: '/tmp/workspace-b', profile_version: 1, connection: conn };
  const readA = await reads.read(scopeA, async () => ({ models: [], skills: [], tools: [] }));
  const readB = await reads.read(scopeB, async () => ({ models: [], skills: [], tools: [] }));

  reportAgentDeletion(ctx, { operation_id: 'del-1', agent_id: 'a', owner_id: 'o1', node_id: 'n', node_epoch: 1, state: 'deleting', purged: 0 }, { state: 'deleted' });

  expect(readA.current()).toBe(false);
  expect(reads.peek(scopeA)).toBeUndefined();
  expect(readB.current()).toBe(true);
  expect(reads.peek(scopeB)).toBe(readB);
});

it('attaches structured error codes on NodeRpc inspection timeout/cancel and clears revision state on revokeNode', async () => {
  vi.useFakeTimers();
  const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
  const { ctx, gateway, makeConnection } = makeGatewayFixture();

  const connection = { id: 1 };
  const rpc = new NodeRpc({
    current: () => connection,
    send: () => true,
    updating: () => false,
    windows: () => false,
  });

  // 1) NodeRpc inspection timeout carries error_code 'catalog_timeout' in catalog_refresh logs.
  const reads = catalogReads(ctx);
  const scope = { owner_id: 'o1', node_id: 'n', agent_id: 'a', node_epoch: 1, connection: makeConnection() };
  const pendingTimeout = expect(
    reads.read(scope, (signal, requestId) => rpc.request('n', 'agent.capabilities.resolve', { request_id: requestId, agent_id: 'a', workspace_root: '/tmp/workspace' }, signal) as any),
  ).rejects.toMatchObject({ statusCode: 504, code: 'catalog_timeout' });
  await vi.advanceTimersByTimeAsync(inspectionTimeouts(false, false).rpcMs);
  await pendingTimeout;
  const timeoutLogs = infoSpy.mock.calls
    .map((args) => { try { return JSON.parse(String(args[0])); } catch { return null; } })
    .filter((entry) => entry?.event === 'catalog_refresh' && entry.result === 'timeout');
  expect(timeoutLogs).toEqual([expect.objectContaining({ status_code: 504, error_code: 'catalog_timeout' })]);

  // 2) NodeRpc inspection abort carries error_code 'catalog_cancelled'.
  const controller = new AbortController();
  controller.abort();
  await expect(
    rpc.request('n', 'node.capabilities.resolve', { request_id: 'aborted' }, controller.signal),
  ).rejects.toMatchObject({ statusCode: 503, code: 'catalog_cancelled' });

  // 3) revokeNode clears modelRevisions even if the node is already offline, so re-register observes a fresh revision.
  const liveConn = makeConnection();
  reads.observeRegistrationRevision(liveConn, { modelRevision: 'rev-1', bootId: 'boot-1', capabilitiesRevision: 0, version: '1.0.0' });
  expect(reads.observeRegistrationRevision(liveConn, { modelRevision: 'rev-1', bootId: 'boot-1', capabilitiesRevision: 0, version: '1.0.0' })).toBe(false);
  gateway.revokeNode('n');
  expect(reads.observeRegistrationRevision(liveConn, { modelRevision: 'rev-1', bootId: 'boot-1', capabilitiesRevision: 0, version: '1.0.0' })).toBe(true);
});
