import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { Gateway } from '../src/gateway.js';
import { registerControlRoutes } from '../src/control-routes.js';
import { connectFixtureGateway, fixture as createControlFixture } from './control-fixture.js';

describe('bugfix-994 settings view=models, timeout fallback, scoped invalidation, and save timeout mapping', () => {
  it('serves view=models without capability inspection and falls back to live_models on catalog timeout', async () => {
    const { ctx, db } = createControlFixture();
    const connection = connectFixtureGateway({ ctx, db });
    const app = Fastify();
    app.setErrorHandler((error: any, _req, reply) => reply.code(error.statusCode ?? 500).send({ detail: error.detail ?? error.message }));
    registerControlRoutes(app, ctx);
    await app.ready();

    let capCalls = 0;
    let modelCalls = 0;
    ctx.gateway.request = async (_node, method) => {
      if (method === 'node.models.catalog') {
        modelCalls++;
        return {
          platform_default_model: 'openai:gpt-6.2',
          models: [
            { name: 'openai:gpt-6.2', provider: 'openai', reasoning: { kind: 'selectable', default: 'medium', levels: ['low', 'medium', 'high'] } },
            { name: 'anthropic:gpt-6.3', provider: 'anthropic', reasoning: { kind: 'selectable', default: 'high', levels: ['medium', 'high'] } },
          ],
        };
      }
      if (method === 'agent.capabilities.resolve') {
        capCalls++;
        throw Object.assign(new Error('Catalog inspection timed out'), { statusCode: 504, code: 'catalog_timeout' });
      }
      return {};
    };

    try {
      // 1) view=models hits only pure-memory node.models.catalog (0 capability inspections) and caches result.
      const modelsRes = await app.inject({ method: 'GET', url: '/im/v1/agents/a/settings?view=models' });
      expect(modelsRes.statusCode, modelsRes.body).toBe(200);
      expect(capCalls).toBe(0);
      expect(modelCalls).toBe(1);
      expect(modelsRes.json().live_capabilities).toBeNull();
      expect(modelsRes.json().live_models.models.map((m: any) => m.name)).toEqual(['openai:gpt-6.2', 'anthropic:gpt-6.3']);

      // 2) Full settings read fails capability inspection with 504 timeout -> still returns live_models and timeout error.
      const fullRes = await app.inject({ method: 'GET', url: '/im/v1/agents/a/settings' });
      expect(fullRes.statusCode, fullRes.body).toBe(200);
      expect(capCalls).toBe(1);
      expect(modelCalls).toBe(1); // Reused in-memory cached live_models!
      const body = fullRes.json();
      expect(body.ready).toBe(false);
      expect(body.live_capabilities).toBeNull();
      expect(body.display.error).toMatchObject({ code: 'timeout' });
      expect(body.live_models.models.map((m: any) => m.name)).toEqual(['openai:gpt-6.2', 'anthropic:gpt-6.3']);

      // 3) view=saved returns cached live_models with zero extra RPCs.
      const savedRes = await app.inject({ method: 'GET', url: '/im/v1/agents/a/settings?view=saved' });
      expect(savedRes.statusCode).toBe(200);
      expect(capCalls).toBe(1);
      expect(modelCalls).toBe(1);
      expect(savedRes.json().live_models.models).toHaveLength(2);
    } finally {
      void connection;
      await app.close();
    }
  });

  it('passes catalog_timeout (504) and catalog_busy (503) through PATCH /config cleanly', async () => {
    const { ctx, db } = createControlFixture();
    connectFixtureGateway({ ctx, db });
    const app = Fastify();
    app.setErrorHandler((error: any, _req, reply) => reply.code(error.statusCode ?? 500).send({ detail: error.detail ?? error.message }));
    registerControlRoutes(app, ctx);
    await app.ready();

    let rejectCode = 'catalog_timeout';
    ctx.gateway.request = async (_node, method, payload) => {
      if (method === 'agent.config.apply') {
        return {
          status: 'rejected',
          operation_id: payload.operation_id,
          candidate_fingerprint: payload.candidate_fingerprint,
          error_code: rejectCode,
          message: `Failed with ${rejectCode}`,
        };
      }
      return {};
    };

    try {
      const timeoutRes = await app.inject({
        method: 'PATCH',
        url: '/im/v1/agents/a/config',
        payload: { profile_version: 1, display_name: 'Timeout Test' },
      });
      expect(timeoutRes.statusCode, timeoutRes.body).toBe(504);
      expect(timeoutRes.json().detail).toMatchObject({ code: 'catalog_timeout' });

      rejectCode = 'catalog_busy';
      const busyRes = await app.inject({
        method: 'PATCH',
        url: '/im/v1/agents/a/config',
        payload: { profile_version: 1, display_name: 'Busy Test' },
      });
      expect(busyRes.statusCode, busyRes.body).toBe(503);
      expect(busyRes.json().detail).toMatchObject({ code: 'catalog_busy' });
    } finally {
      await app.close();
    }
  });

  it('invalidates only target agent and shared-workspace siblings on agent-scoped node.capabilities.changed without background preview storms', async () => {
    const { ctx, db } = createControlFixture();
    const connection = connectFixtureGateway({ ctx, db });
    const gateway = new Gateway(ctx);
    gateway.nodes.set('n', connection);
    // Add sibling agent b (same workspace as a) and unrelated agent c (different workspace).
    const now = new Date().toISOString();
    const rowA = db.prepare("SELECT * FROM agent_profiles WHERE agent_id='a'").get() as Record<string, any>;
    const insert = db.prepare(`INSERT INTO agent_profiles (agent_id,owner_id,space_id,node_id,display_name,description,workspace_root,skills_json,skills_selection_mode,tool_allowlist_json,features_json,collaboration_scope,model_fallbacks_json,profile_version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    insert.run('b', rowA.owner_id, rowA.space_id, 'n', 'Sibling B', '', rowA.workspace_root, '[]', 'explicit_denylist', '[]', '{}', 'team', '[]', 1, now, now);
    insert.run('c', rowA.owner_id, rowA.space_id, 'n', 'Other C', '', '/tmp/other-ws', '[]', 'explicit_denylist', '[]', '{}', 'team', '[]', 1, now, now);

    const app = Fastify();
    app.setErrorHandler((error: any, _req, reply) => reply.code(error.statusCode ?? 500).send({ detail: error.detail ?? error.message }));
    registerControlRoutes(app, ctx);
    await app.ready();

    const calls: string[] = [];
    ctx.gateway.request = async (_node, method, payload) => {
      if (method === 'agent.capabilities.resolve') {
        calls.push(String(payload.agent_id));
        return { capabilities: { models: [{ name: 'm1', provider: 'p' }], tools: [], skills: [] } };
      }
      if (method === 'node.capabilities.resolve') {
        calls.push('preview');
        return { capabilities: { models: [{ name: 'm1', provider: 'p' }], tools: [], skills: [] } };
      }
      return {};
    };

    try {
      // Warm all three agent caches.
      await app.inject({ method: 'GET', url: '/im/v1/agents/a/settings' });
      await app.inject({ method: 'GET', url: '/im/v1/agents/b/settings' });
      await app.inject({ method: 'GET', url: '/im/v1/agents/c/settings' });
      expect(calls).toEqual(['a', 'b', 'c']);

      // Agent-scoped invalidation for 'a' must invalidate 'a' and shared-workspace 'b', keep 'c' warm, and NOT trigger 'preview'.
      await (gateway as any).handleFrame(connection, 'node.capabilities.changed', { node_id: 'n', agent_id: 'a' });
      await new Promise(r => setImmediate(r));
      expect(calls).toEqual(['a', 'b', 'c']);

      await app.inject({ method: 'GET', url: '/im/v1/agents/c/settings' });
      expect(calls).toEqual(['a', 'b', 'c']); // c stayed cached!
      await app.inject({ method: 'GET', url: '/im/v1/agents/a/settings' });
      await app.inject({ method: 'GET', url: '/im/v1/agents/b/settings' });
      expect(calls).toEqual(['a', 'b', 'c', 'a', 'b']); // a and shared-workspace b refreshed!
    } finally {
      await app.close();
    }
  });
});
