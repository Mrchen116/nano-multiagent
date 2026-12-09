import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { NanoHaloEvaluationController } from '../lib/evaluation.js';

it('supports includeHaloMcpTools=false, disableScheduleTools, per-turn budget reset, and rolloverWindow compaction recovery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-halo-rollover-'));
  const startMs = Date.UTC(2026, 5, 1, 8, 0, 0);
  const identity = {
    agentId: `pa_${randomUUID().slice(0, 8)}`,
    ownerId: `owner_${randomUUID().slice(0, 8)}`,
    nodeId: `node_${randomUUID().slice(0, 8)}`,
    bindingId: `bind_${randomUUID().slice(0, 8)}`,
    conversationId: `conv_${randomUUID().slice(0, 8)}`,
    rootSessionId: `sess_${randomUUID().slice(0, 8)}`,
  };

  const stubPluginPath = join(root, 'stub-llm.mjs');
  await writeFile(
    stubPluginPath,
    `export const name = 'pmbench-rollover-stub-llm';
export const inject = ['llm'];
export function apply(ctx) {
  ctx.on('llm/stream', async function* () {
    yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 5 } };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Acknowledged.' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}
`,
  );

  const controller = new NanoHaloEvaluationController({
    provider: 'stub-eval',
    model: 'stub-model',
    providerPatch: [
      {
        id: 'llm-pi-ai',
        config: {
          providers: {
            'stub-eval': {
              api: 'openai-completions',
              baseURL: 'http://127.0.0.1:9',
              apiKeyEnv: 'STUB_EVAL_KEY',
              models: [{ id: 'stub-model', contextWindow: 128_000, maxTokens: 1024 }],
            },
          },
        },
      },
      { insert: [{ id: 'pmbench-rollover-stub-llm', name: stubPluginPath }] },
    ],
    builtinSkillsRoot: join(process.cwd(), 'packages', 'personal-assistant', 'assets', 'skills'),
    timeZone: 'UTC',
    approvalMode: 'mock-skip',
    includeHaloMcpTools: false,
    extraMcpTools: ['pm_query_state', 'pm_submit_step'],
    extraAlwaysAllowTools: ['pm_query_state', 'pm_submit_step'],
    disableScheduleTools: true,
    environment: { STUB_EVAL_KEY: 'stub-secret' },
    createProduct: () => ({
      call: async () => ({ ok: true }),
      taskContext: {
        prepare: async () => ({ messages: [], revoked: [] }),
        commit: async () => ({ confirmed: [] }),
      },
      taskExecution: {
        snapshot: async () => ({
          kind: 'quiescent',
          tasks: [{
            graph_id: 'g_1',
            node_id: 'n_1',
            title: 'Check portal for intake form',
            status: 'waiting',
            revision: 1,
            updated_at: '2026-06-01T08:00:00.000Z',
            conversation: { id: identity.conversationId },
            conversation_ref: 'c_eval01',
            delivery_target: 'c_eval01',
            relative_url: '/tasks/g_1',
            wait: {
              kind: 'external_state',
              reason: 'Wait for appointment portal form',
              condition: 'Portal posts intake form',
            },
          }],
        }),
        ack: async () => ({ ok: true }),
      },
      close: () => {},
    }),
  });

  let sandbox: Awaited<ReturnType<NanoHaloEvaluationController['startSandbox']>> | undefined;
  try {
    sandbox = await controller.startSandbox({
      stage: 'lifecycle',
      directory: join(root, 'sandbox'),
      identity,
      initialLogicalNowMs: startMs,
      limits: { maxModelCalls: 1, maxOutputTokens: 512, timeoutMs: 30_000 },
      includeMcpTools: true,
    });

    // Verify HALO tools excluded, extra PM tools included, and schedule_* disabled.
    expect(sandbox.configuration.features?.cron_scheduling).toBe(false);
    expect(sandbox.configuration.toolAllowlist).toContain('pm_query_state');
    expect(sandbox.configuration.toolAllowlist).toContain('pm_submit_step');
    expect(sandbox.configuration.toolAllowlist).not.toContain('email_list_emails');
    expect(sandbox.configuration.toolAllowlist?.some(t => t.startsWith('schedule_'))).toBe(false);
    expect(sandbox.configuration.approval?.alwaysAllowTools).toEqual(['pm_query_state', 'pm_submit_step']);

    await sandbox.client.rpc.request('session.ensure', {
      sessionId: identity.rootSessionId,
      agentId: identity.agentId,
      ownerId: identity.ownerId,
      cwd: sandbox.workspace,
      revision: '1',
    });

    // Turn 1 uses the 1-call per-turn budget.
    await sandbox.beginTurn(1, { resetTurn: true });
    await sandbox.client.rpc.request('session.submit', {
      sessionId: identity.rootSessionId,
      inputId: 'in_1',
      mode: 'followup',
      content: [{ type: 'text', text: 'Step 1 kickoff' }],
      source: { kind: 'human', actorId: identity.ownerId, channel: 'web', messageId: 'm_1' },
    });
    const idle1 = await sandbox.idle();
    expect(idle1.budgetExhausted).toBe(false);
    expect(idle1.usage.modelCalls).toBe(1);

    // Native compaction rollover creates a compact-checkpoint boundary.
    const rolled = await sandbox.rolloverWindow({ timestamp: startMs + 60_000, windowIndex: 1 });
    expect(rolled.rolledOver).toBe(true);

    // Turn 2 with resetTurn=true succeeds even though cumulative modelCalls is already 1,
    // and TaskExecutionDriver injects <active-task-checklist> on the first post-compaction wake.
    await sandbox.beginTurn(1, { resetTurn: true });
    await sandbox.client.rpc.request('session.submit', {
      sessionId: identity.rootSessionId,
      inputId: 'in_2',
      mode: 'followup',
      content: [{ type: 'text', text: 'Step 2 after compaction' }],
      source: { kind: 'human', actorId: identity.ownerId, channel: 'web', messageId: 'm_2' },
    });
    const idle2 = await sandbox.idle();
    expect(idle2.budgetExhausted).toBe(false);
    expect(idle2.usage.modelCalls).toBe(2);

    const rawLog = await readFile(join(sandbox.audit, 'requests.jsonl'), 'utf8');
    expect(rawLog).toContain('<active-task-checklist');
    expect(rawLog).toContain('Check portal for intake form');
  } finally {
    if (sandbox) await sandbox.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
