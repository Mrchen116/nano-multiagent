import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import {
  agentConfigurationFingerprint,
  canonicalAgentConfiguration,
  type WorkerRuntimeCatalogItem,
} from '@nano/product-contracts';
import { candidateFingerprint } from '../src/control.js';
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

const sampleWorkerRuntimes: WorkerRuntimeCatalogItem[] = [
  {
    runtime: 'dsh',
    enabled: true,
    available: true,
    resolved_path: null,
    detail: 'Ready',
    model_probe_status: 'ready',
    default_model: 'model',
    models: [{ id: 'model', is_default: true }],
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
    models: [{ id: 'gpt-5.4', is_default: true }, { id: 'o4-mini' }],
    checked_at: '2026-12-01T00:00:00.000Z',
  },
];

describe('IM server worker_policy persistence, dual fingerprint parity, and worker refresh', () => {
  it('keeps IM candidateFingerprint byte-identical with product-contracts agentConfigurationFingerprint', () => {
    const base = {
      agent_id: 'a',
      display_name: 'Global Helper',
      default_model: 'deepseek:deepseek-chat',
      model_fallbacks: [],
      reasoning_effort: 'high',
      tool_allowlist: ['bash'],
      skills: [],
      skills_selection_mode: 'explicit_denylist',
      workspace_root: '/tmp/ws',
      work_mode: 'global' as const,
      features: {
        intelligent_ui: true,
        task_graph: true,
        dreaming: false,
        cron_scheduling: true,
        heartbeat: false,
      },
      worker_policy: null,
    };

    const contractNull = agentConfigurationFingerprint(canonicalAgentConfiguration(base));
    const imNull = candidateFingerprint(base);
    expect(imNull).toBe(contractNull);
    const native = {...base, execution_mode:'native' as const};
    expect(candidateFingerprint(native)).toBe(agentConfigurationFingerprint(native));
    expect(candidateFingerprint(native)).not.toBe(imNull);

    const withPolicy = {
      ...base,
      worker_policy: {
        allowed_runtimes: ['codex', 'dsh'] as ('codex' | 'dsh')[],
        default_runtime: 'codex' as const,
        runtime_models: {
          codex: { default_model: 'gpt-5.4', allowed_models: ['gpt-5.4', 'o4-mini'] },
        },
      },
    };
    const contractCustom = agentConfigurationFingerprint(canonicalAgentConfiguration(withPolicy));
    const imCustom = candidateFingerprint(withPolicy);
    expect(imCustom).toBe(contractCustom);
    expect(imCustom).not.toBe(imNull);
  });

  it('persists worker_policy on Global agents, rejects on single_thread, projects revoked_runtimes, and refreshes node workers', async () => {
    const { app, ctx, db } = setup();
    db.prepare("UPDATE agent_profiles SET work_mode='global' WHERE agent_id='a'").run();

    let currentCatalog = sampleWorkerRuntimes;
    const requests: Array<{ action: string; payload: unknown }> = [];
    ctx.gateway.request = vi.fn(async (_node, action, payload: any) => {
      requests.push({ action, payload });
      if (action === 'agent.capabilities.resolve' || action === 'node.capabilities.resolve') {
        return {
          capabilities: {
            models: [{ name: 'model', display_name: 'Model' }],
            platform_default_model: 'model',
            features: [],
            tools: [
              { name: 'task_graph', description: 'Tasks' },
              { name: 'schedule_create', description: 'Schedule' },
              { name: 'schedule_list', description: 'Schedule' },
              { name: 'schedule_view', description: 'Schedule' },
              { name: 'schedule_edit', description: 'Schedule' },
            ],
            skills: [],
            worker_runtimes: currentCatalog,
          },
        };
      }
      if (action === 'node.workers.refresh') {
        currentCatalog = [
          currentCatalog[0]!,
          {
            ...currentCatalog[1]!,
            models: [{ id: 'gpt-5.4', is_default: true }, { id: 'o4-mini' }, { id: 'gpt-5.4-mini' }],
          },
        ];
        return { worker_runtimes: currentCatalog };
      }
      if (action === 'agent.config.apply' || action === 'agent.create') {
        return {
          status: 'applied',
          operation_id: payload.operation_id,
          candidate_fingerprint: payload.candidate_fingerprint,
          agent: {
            ...payload.agent,
            workspace_root: payload.agent.workspace_root ?? '/tmp/ws',
          },
        };
      }
      return { ok: true };
    });

    try {
      // Creation path persists customized worker_policy on Global agents (regression for F1)
      const created = await app.inject({
        method: 'POST',
        url: '/im/v1/nodes/n/agents',
        payload: {
          agent_id: 'created-with-policy',
          display_name: 'Created Policy Agent',
          work_mode: 'global',
          worker_policy: {
            allowed_runtimes: ['codex'],
            default_runtime: 'codex',
            runtime_models: {
              codex: { default_model: 'gpt-5.4', allowed_models: ['gpt-5.4'] },
            },
          },
        },
      });
      expect(created.statusCode, JSON.stringify(created.json())).toBe(201);
      expect(created.json().execution_mode).toBe('native');
      expect(created.json().worker_policy).toEqual({
        allowed_runtimes: ['codex'],
        default_runtime: 'codex',
        runtime_models: {
          codex: { default_model: 'gpt-5.4', allowed_models: ['gpt-5.4'] },
        },
      });
      const createdRow = db.prepare("SELECT worker_policy_json FROM agent_profiles WHERE agent_id='created-with-policy'").get() as { worker_policy_json: string | null };
      expect(JSON.parse(createdRow.worker_policy_json!)).toEqual({
        allowed_runtimes: ['codex'],
        default_runtime: 'codex',
        runtime_models: {
          codex: { default_model: 'gpt-5.4', allowed_models: ['gpt-5.4'] },
        },
      });

      // Creation path rejects worker_policy on single_thread agents
      const rejectedCreate = await app.inject({
        method: 'POST',
        url: '/im/v1/nodes/n/agents',
        payload: {
          agent_id: 'created-single-bad',
          display_name: 'Single Bad',
          work_mode: 'single_thread',
          worker_policy: {
            allowed_runtimes: ['dsh'],
            default_runtime: 'dsh',
          },
        },
      });
      expect(rejectedCreate.statusCode).toBe(422);

      const patch = await app.inject({
        method: 'PATCH',
        url: '/im/v1/agents/a/config',
        payload: {
          profile_version: 1,
          display_name: 'Agent',
          system_prompt: '',
          work_mode: 'global',
          worker_policy: {
            allowed_runtimes: ['dsh', 'codex'],
            default_runtime: 'codex',
            runtime_models: {
              codex: { default_model: 'gpt-5.4' },
            },
          },
        },
      });
      expect(patch.statusCode, JSON.stringify(patch.json())).toBe(200);
      expect(patch.json().execution_mode).toBe('super');
      expect(patch.json().worker_policy).toEqual({
        allowed_runtimes: ['dsh', 'codex'],
        default_runtime: 'codex',
        runtime_models: {
          codex: { default_model: 'gpt-5.4' },
        },
      });

      const refresh = await app.inject({
        method: 'POST',
        url: '/im/v1/nodes/n/workers/refresh',
      });
      expect(refresh.statusCode).toBe(200);
      expect(refresh.json().worker_runtimes[1].models).toHaveLength(3);
      expect(requests.some(r => r.action === 'node.workers.refresh')).toBe(true);

      // Simulate node disabling codex -> settings view projects revoked_runtimes: ['codex']
      currentCatalog = [
        currentCatalog[0]!,
        { ...currentCatalog[1]!, enabled: false },
      ];
      await app.inject({ method: 'POST', url: '/im/v1/nodes/n/workers/refresh' });
      const settings = await app.inject('/im/v1/agents/a/settings');
      expect(settings.statusCode).toBe(200);
      const body = settings.json();
      expect(body.config.worker_policy.allowed_runtimes).toEqual(['dsh', 'codex']);
      expect(body.display.data.revoked_runtimes).toEqual(['codex']);

      // Rejects worker_policy on single_thread agent
      db.prepare("UPDATE agent_profiles SET work_mode='single_thread', worker_policy_json=NULL WHERE agent_id='a'").run();
      const rejected = await app.inject({
        method: 'PATCH',
        url: '/im/v1/agents/a/config',
        payload: {
          profile_version: 2,
          display_name: 'Agent',
          system_prompt: '',
          work_mode: 'single_thread',
          worker_policy: {
            allowed_runtimes: ['dsh'],
            default_runtime: 'dsh',
          },
        },
      });
      expect(rejected.statusCode).toBe(422);
    } finally {
      await app.close();
    }
  });
});
