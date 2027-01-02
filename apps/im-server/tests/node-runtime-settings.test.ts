import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { WorkerRuntimeCatalogItem } from '@nano/product-contracts';
import { registerControlRoutes } from '../src/control-routes.js';
import { connectFixtureGateway, fixture } from './control-fixture.js';

function setup() {
  const f = fixture();
  const connection = connectFixtureGateway(f);
  const app = Fastify();
  app.setErrorHandler((error: any, _req, reply) =>
    reply.code(error.statusCode ?? 500).send({ detail: error.detail ?? error.message }),
  );
  registerControlRoutes(app, f.ctx);
  return { ...f, app, connection };
}

const sampleRuntimes: WorkerRuntimeCatalogItem[] = [
  {
    runtime: 'dsh',
    enabled: true,
    available: true,
    resolved_path: null,
    detail: 'Ready',
    model_probe_status: 'ready',
    default_model: 'deepseek:chat',
    models: [{ id: 'deepseek:chat', is_default: true }],
    checked_at: '2026-12-01T00:00:00.000Z',
  },
  {
    runtime: 'codex',
    enabled: true,
    available: true,
    resolved_path: '/usr/local/bin/codex',
    detail: 'Found',
    model_probe_status: 'ready',
    default_model: 'gpt-5.4',
    models: [{ id: 'gpt-5.4', is_default: true }],
    checked_at: '2026-12-01T00:00:00.000Z',
  },
];

describe('PATCH /im/v1/nodes/:node_id/runtime-settings & capabilities tool_approval_model', () => {
  it('validates body, updates node runtime settings via RPC, invalidates capabilities cache, and surfaces tool_approval_model', async () => {
    const { app, ctx, connection } = setup();
    let approvalModel: string | null = 'deepseek:reasoner';
    let currentRuntimes = sampleRuntimes;
    let capReadCount = 0;

    ctx.gateway.request = vi.fn(async (_node, action, payload: any) => {
      if (action === 'node.capabilities.resolve' || action === 'agent.capabilities.resolve') {
        capReadCount += 1;
        return {
          capabilities: {
            models: [
              { name: 'deepseek:chat', display_name: 'DeepSeek Chat' },
              { name: 'deepseek:reasoner', display_name: 'DeepSeek Reasoner' },
            ],
            platform_default_model: 'deepseek:chat',
            tool_approval_model: approvalModel,
            skills: [],
            tools: [],
            features: [],
            worker_runtimes: currentRuntimes,
          },
        };
      }
      if (action === 'node.runtime_settings.update') {
        if (payload.tool_approval_model === 'unregistered:model') {
          return {
            error_code: 'unregistered_approval_model',
            message: 'llm.tool_approval_model is not registered',
          };
        }
        if (Array.isArray(payload.worker_runtimes)) {
          const set = new Set(payload.worker_runtimes);
          currentRuntimes = sampleRuntimes.map(item => ({ ...item, enabled: set.has(item.runtime) }));
        }
        if (payload.tool_approval_model !== undefined) {
          approvalModel = payload.tool_approval_model;
        }
        return {
          worker_runtimes: currentRuntimes,
          tool_approval_model: approvalModel,
        };
      }
      return { ok: true };
    });

    try {
      // Initial capabilities read includes tool_approval_model
      const cap0 = await app.inject({ method: 'GET', url: '/im/v1/nodes/n/capabilities' });
      expect(cap0.statusCode).toBe(200);
      expect(cap0.json().tool_approval_model).toBe('deepseek:reasoner');
      expect(capReadCount).toBe(1);

      // Empty body -> 422
      const emptyRes = await app.inject({
        method: 'PATCH',
        url: '/im/v1/nodes/n/runtime-settings',
        payload: {},
      });
      expect(emptyRes.statusCode).toBe(422);

      // Empty worker_runtimes -> 422
      const zeroRtRes = await app.inject({
        method: 'PATCH',
        url: '/im/v1/nodes/n/runtime-settings',
        payload: { worker_runtimes: [] },
      });
      expect(zeroRtRes.statusCode).toBe(422);

      // Unknown runtime -> 422
      const badRtRes = await app.inject({
        method: 'PATCH',
        url: '/im/v1/nodes/n/runtime-settings',
        payload: { worker_runtimes: ['unknown'] },
      });
      expect(badRtRes.statusCode).toBe(422);

      // Unregistered approval model from node -> 422
      const badModelRes = await app.inject({
        method: 'PATCH',
        url: '/im/v1/nodes/n/runtime-settings',
        payload: { tool_approval_model: 'unregistered:model' },
      });
      expect(badModelRes.statusCode).toBe(422);

      // Valid hot-apply update -> 200 and invalidates capabilities cache
      const okRes = await app.inject({
        method: 'PATCH',
        url: '/im/v1/nodes/n/runtime-settings',
        payload: { worker_runtimes: ['dsh'], tool_approval_model: null },
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json()).toMatchObject({
        node_id: 'n',
        tool_approval_model: null,
      });
      expect(okRes.json().worker_runtimes.find((r: any) => r.runtime === 'codex')?.enabled).toBe(false);

      // Next capabilities read hits node (cache invalidated) and returns updated tool_approval_model
      const cap1 = await app.inject({ method: 'GET', url: '/im/v1/nodes/n/capabilities' });
      expect(cap1.statusCode).toBe(200);
      expect(cap1.json().tool_approval_model).toBeNull();
      expect(capReadCount).toBe(2);

      // Foreign owner -> 404
      const foreignRes = await app.inject({
        method: 'PATCH',
        url: '/im/v1/nodes/n/runtime-settings',
        headers: { 'x-user': 'u2' },
        payload: { worker_runtimes: ['dsh'] },
      });
      expect(foreignRes.statusCode).toBe(404);

      // Update gate active -> 409
      (ctx as any).updates = {
        gate: (id: string) =>
          id === 'n' ? { code: 'node_updating', message: 'Node update in progress' } : null,
      };
      const gatedRes = await app.inject({
        method: 'PATCH',
        url: '/im/v1/nodes/n/runtime-settings',
        payload: { worker_runtimes: ['dsh'] },
      });
      expect(gatedRes.statusCode).toBe(409);
      (ctx as any).updates = undefined;

      // Offline node -> 503
      ctx.gateway.nodes.delete('n');
      const offlineRes = await app.inject({
        method: 'PATCH',
        url: '/im/v1/nodes/n/runtime-settings',
        payload: { worker_runtimes: ['dsh'] },
      });
      expect(offlineRes.statusCode).toBe(503);
    } finally {
      await app.close();
    }
  });

  it.each(['save', 'refresh'])('waits for a slow ACP %s through the HTTP route', async (action) => {
    const {app, ctx} = setup();
    await app.ready();
    vi.useFakeTimers({toFake:['setTimeout', 'clearTimeout']});
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    ctx.gateway.request = vi.fn(async (_node, _command, _payload, signal) => {
      entered();
      await new Promise(resolve => setTimeout(resolve, 35_000));
      if (signal?.aborted) throw signal.reason;
      return {worker_runtimes:sampleRuntimes, catalog_item:sampleRuntimes[0]};
    }) as typeof ctx.gateway.request;
    try {
      const response = app.inject(action === 'save' ? {
        method:'PUT', url:'/im/v1/nodes/n/acp-workers/acp:slow',
        payload:{display_name:'Slow ACP', command:'slow', args:[]},
      } : {method:'POST', url:'/im/v1/nodes/n/workers/refresh', payload:{}}).then(value => value);
      await started;
      await vi.advanceTimersByTimeAsync(35_000);
      expect((await response).statusCode).toBe(200);
    } finally {
      vi.useRealTimers();
      await app.close();
    }
  });

  it('supports PUT and DELETE /im/v1/nodes/:node_id/acp-workers/:runtime_id with validation, authz, and error mapping', async () => {
    const { app, ctx } = setup();
    const customItem: WorkerRuntimeCatalogItem = {
      runtime: 'acp:opencode',
      display_name: 'OpenCode',
      source: 'custom_acp',
      enabled: true,
      available: true,
      resolved_path: '/usr/local/bin/opencode',
      detail: 'Ready',
      model_probe_status: 'ready',
      default_model: 'opencode-pro',
      models: [{ id: 'opencode-pro', is_default: true }],
      checked_at: '2026-12-10T00:00:00.000Z',
      acp: { command: 'opencode', args: ['acp'], env_keys: ['OPENCODE_KEY'] },
    };

    ctx.gateway.request = vi.fn(async (_node, action, payload: any) => {
      if (action === 'node.acp_workers.upsert') {
        if (payload.runtime_id === 'acp:probe-fail') {
          return { error_code: 'acp_worker_probe_failed', message: 'ACP v1 握手失败：未找到命令' };
        }
        return { worker_runtimes: [...sampleRuntimes, customItem], catalog_item: customItem };
      }
      if (action === 'node.acp_workers.delete') {
        if (payload.runtime_id === 'acp:only-one') {
          return { error_code: 'cannot_delete_last_enabled_runtime', message: 'Cannot delete the only enabled runtime' };
        }
        return { worker_runtimes: sampleRuntimes };
      }
      if (action === 'node.runtime_settings.update') {
        return { worker_runtimes: [...sampleRuntimes, customItem], tool_approval_model: null };
      }
      return { ok: true };
    });

    try {
      // Invalid slug -> 422
      const badSlug = await app.inject({
        method: 'PUT',
        url: '/im/v1/nodes/n/acp-workers/not-acp',
        payload: { display_name: 'Bad', command: 'foo', args: [] },
      });
      expect(badSlug.statusCode).toBe(422);

      // Probe failure before write -> 422 acp_worker_probe_failed (not 502)
      const probeFail = await app.inject({
        method: 'PUT',
        url: '/im/v1/nodes/n/acp-workers/acp:probe-fail',
        payload: { display_name: 'Broken', command: 'broken-acp', args: [] },
      });
      expect(probeFail.statusCode).toBe(422);
      expect(probeFail.json()).toMatchObject({
        detail: {
          code: 'acp_worker_probe_failed',
          message: 'ACP v1 握手失败：未找到命令',
        },
      });

      // Valid upsert -> 200
      const upserted = await app.inject({
        method: 'PUT',
        url: '/im/v1/nodes/n/acp-workers/acp:opencode',
        payload: {
          display_name: 'OpenCode',
          command: 'opencode',
          args: ['acp'],
          env_updates: [{ key: 'OPENCODE_KEY', value: 'secret-123' }],
        },
      });
      expect(upserted.statusCode).toBe(200);
      expect(upserted.json().catalog_item).toMatchObject({ runtime: 'acp:opencode', display_name: 'OpenCode' });

      // PATCH runtime-settings accepts acp:<slug>
      const patched = await app.inject({
        method: 'PATCH',
        url: '/im/v1/nodes/n/runtime-settings',
        payload: { worker_runtimes: ['dsh', 'acp:opencode'] },
      });
      expect(patched.statusCode).toBe(200);

      // Deleting last enabled runtime -> 409
      const delLast = await app.inject({
        method: 'DELETE',
        url: '/im/v1/nodes/n/acp-workers/acp:only-one',
      });
      expect(delLast.statusCode).toBe(409);

      // Valid delete -> 200
      const deleted = await app.inject({
        method: 'DELETE',
        url: '/im/v1/nodes/n/acp-workers/acp:opencode',
      });
      expect(deleted.statusCode).toBe(200);

      // Foreign owner -> 404
      const foreign = await app.inject({
        method: 'DELETE',
        url: '/im/v1/nodes/n/acp-workers/acp:opencode',
        headers: { 'x-user': 'u2' },
      });
      expect(foreign.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('supports POST /im/v1/nodes/:node_id/acp-workers/probe with available_modes, default_mode, and auth/online guards', async () => {
    const { app, ctx } = setup();
    const probePayload = {
      outcome: 'ready' as const,
      available: true,
      resolved_path: '/usr/local/bin/kimi',
      detail: '已检测到 · /usr/local/bin/kimi',
      default_model: 'kimi-k2',
      models: [{ id: 'kimi-k2', is_default: true }],
      available_modes: [
        { id: 'default', name: 'Default', description: 'Require confirmation for sensitive actions.' },
        { id: 'auto', name: 'Auto' },
      ],
      default_mode: 'default',
      checked_at: '2026-12-26T00:00:00.000Z',
    };
    ctx.gateway.request = vi.fn(async (_node, action) => {
      if (action === 'node.acp_workers.probe') {
        return { probe: probePayload };
      }
      return { ok: true };
    });

    try {
      const okRes = await app.inject({
        method: 'POST',
        url: '/im/v1/nodes/n/acp-workers/probe',
        payload: { command: 'kimi', args: ['acp'] },
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json()).toEqual({
        node_id: 'n',
        probe: {
          ...probePayload,
          available_modes: [
            { id: 'default', name: 'Default', description: 'Require confirmation for sensitive actions.', risk_tier: 'conservative' },
            { id: 'auto', name: 'Auto', risk_tier: 'balanced' },
          ],
        },
      });

      // Foreign owner -> 404
      const foreign = await app.inject({
        method: 'POST',
        url: '/im/v1/nodes/n/acp-workers/probe',
        headers: { 'x-user': 'u2' },
        payload: { command: 'kimi', args: ['acp'] },
      });
      expect(foreign.statusCode).toBe(404);

      // Invalid payload (empty command) -> 422
      const bad = await app.inject({
        method: 'POST',
        url: '/im/v1/nodes/n/acp-workers/probe',
        payload: { command: '   ', args: [] },
      });
      expect(bad.statusCode).toBe(422);

      // Offline node -> 503
      ctx.gateway.nodes.delete('n');
      const offline = await app.inject({
        method: 'POST',
        url: '/im/v1/nodes/n/acp-workers/probe',
        payload: { command: 'kimi', args: ['acp'] },
      });
      expect(offline.statusCode).toBe(503);
    } finally {
      await app.close();
    }
  });
});

it('authorizes real model verification on the owned node and restricts restart to known Global agents', async () => {
  const {app,ctx}=setup();
  const payload={action:'verify',verification_id:'check',main_runtime:'acp:lab'};
  const request=vi.fn(async()=>({status:'verified',ticket:'proof'}));
  ctx.gateway.request=request as any;
  try {
    expect((await app.inject({method:'POST',url:'/im/v1/nodes/unknown/runtime-verification',payload})).statusCode).toBe(404);
    expect(request).not.toHaveBeenCalled();
    const reply=await app.inject({method:'POST',url:'/im/v1/nodes/n/runtime-verification',payload});
    expect(reply.json()).toEqual({status:'verified',ticket:'proof'});
    expect(request).toHaveBeenCalledWith('n','node.runtime.verify',payload);
    expect((await app.inject({method:'POST',url:'/im/v1/agents/unknown/restart',payload:{}})).statusCode).toBe(404);
  } finally {await app.close();}
});

it('reports disabled before restarting an owned assistant', async () => {
  const {app,db,ctx}=setup();
  db.exec("UPDATE agent_profiles SET work_mode='global' WHERE agent_id='a'; UPDATE agent_lifecycle SET desired='disabled' WHERE agent_id='a'");
  ctx.gateway.request=vi.fn();
  try {
    const res=await app.inject({method:'POST',url:'/im/v1/agents/a/restart',payload:{}});
    expect(res.statusCode).toBe(409);
    expect(res.json().detail.code).toBe('agent_disabled');
    expect(ctx.gateway.request).not.toHaveBeenCalled();
  } finally {await app.close();}
});

it('restarts only an owned Global without testing the model or accepting a draft', async () => {
  const {app,db,ctx}=setup();
  const request=vi.fn(async()=>({ok:true,resumed:true}));
  ctx.gateway.request=request as any;
  const url='/im/v1/agents/a/restart';
  db.exec("UPDATE agent_profiles SET work_mode='global' WHERE agent_id='a'");
  try {
    expect((await app.inject({method:'POST',url,headers:{'x-user':'u2'},payload:{}})).statusCode).toBe(404);
    expect((await app.inject({method:'POST',url,payload:{default_model:'override'}})).statusCode).toBe(422);
    expect(request).not.toHaveBeenCalled();
    const reply=await app.inject({method:'POST',url,payload:{}});
    expect(reply.json()).toEqual({ok:true,resumed:true});
    expect(request).toHaveBeenCalledExactlyOnceWith('n','agent.runtime.restart',{agent_id:'a',lifecycle_revision:expect.any(Number)});
  } finally {await app.close();}
});

it('reports a computer update before starting either a test or a restart', async () => {
  const {app,db,ctx}=setup();
  db.exec("UPDATE agent_profiles SET work_mode='global' WHERE agent_id='a'");
  ctx.gateway.request=vi.fn();
  (ctx as any).updates={gate:()=>({code:'node_updating',message:'Node update in progress'})};
  try {
    for (const url of ['/im/v1/agents/a/restart','/im/v1/nodes/n/runtime-verification']) {
      const result=await app.inject({method:'POST',url,payload:{}});
      expect(result.statusCode).toBe(409);
      expect(result.json().detail.code).toBe('node_updating');
    }
    expect(ctx.gateway.request).not.toHaveBeenCalled();
  } finally {await app.close();}
});
