import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WorkerRuntimeCatalogItem } from '@nano/product-contracts';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('DSH integration hot-apply of node worker_runtimes and approval.reviewer', () => {
  it('updates live workerRuntimes and approval.reviewer via runtime notifications without restarting the session', async () => {
    const home = await mkdtemp(join(tmpdir(), 'nano-rt-hot-'));
    tempDirs.push(home);
    let client: RuntimeClient | undefined;

    await writeFile(
      join(home, 'fixture.mjs'),
      `import { appendFile } from 'node:fs/promises';
      export const name = 'hot-apply-fixture';
      export const inject = ['llm'];
      export function apply(ctx) {
        ctx.on('llm/stream', async function*(o) {
          await appendFile(process.env.DSH_HOME + '/requests.jsonl', JSON.stringify({ messages: o.messages }) + '\\n');
          const text = JSON.stringify(o.messages);
          if (text.includes('LIST_INITIAL') && !text.includes('call-list-initial')) {
            yield {
              type: 'block-end',
              index: 0,
              block: {
                type: 'tool-call',
                id: 'call-list-initial',
                name: 'delegate_worker',
                arguments: JSON.stringify({ action: 'list_runtimes' }),
              },
            };
            yield { type: 'finish', reason: { kind: 'tool-calls' }, usage: { inputTokens: 10, outputTokens: 5 } };
            return;
          }
          if (text.includes('LIST_AFTER_HOT') && !text.includes('call-list-hot')) {
            yield {
              type: 'block-end',
              index: 0,
              block: {
                type: 'tool-call',
                id: 'call-list-hot',
                name: 'delegate_worker',
                arguments: JSON.stringify({ action: 'list_runtimes' }),
              },
            };
            yield { type: 'finish', reason: { kind: 'tool-calls' }, usage: { inputTokens: 10, outputTokens: 5 } };
            return;
          }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } };
          yield { type: 'finish', reason: { kind: 'stop' }, usage: { inputTokens: 10, outputTokens: 5 } };
        });
      }`,
      'utf8',
    );

    const initialCatalog: WorkerRuntimeCatalogItem[] = [
      {
        runtime: 'dsh',
        enabled: true,
        available: true,
        resolved_path: null,
        detail: 'Ready',
        model_probe_status: 'ready',
        default_model: 'fixture:main-model',
        models: [{ id: 'fixture:main-model', is_default: true }],
        checked_at: '2026-12-01T00:00:00.000Z',
      },
      {
        runtime: 'claude',
        enabled: false,
        available: true,
        resolved_path: '/bin/claude',
        detail: 'Found',
        model_probe_status: 'ready',
        default_model: 'claude-sonnet-4-6',
        models: [{ id: 'claude-sonnet-4-6', is_default: true }],
        checked_at: '2026-12-01T00:00:00.000Z',
      },
    ];

    const config = {
      agentId: 'g1',
      revision: '1',
      mode: 'global' as const,
      provider: 'fixture',
      model: 'main-model',
      displayName: 'Global Hot',
      workerRuntime: 'dsh' as const,
      workerRuntimes: ['dsh' as const],
      workerPolicy: null,
      approval: {
        mode: 'cc' as const,
        reviewer: { provider: 'fixture', model: 'main-model' },
      },
      features: { intelligent_ui: false, task_graph: false, memory_curation: false, skill_creation: false },
      toolAllowlist: ['read'],
    };
    const binding = {
      sessionId: 'global-hot-1',
      agentId: 'g1',
      revision: '1',
      ownerId: 'owner',
      cwd: home,
    };

    try {
      await prepareProfile(home, [
        {
          id: 'llm-pi-ai',
          config: {
            providers: {
              fixture: {
                api: 'openai-completions',
                baseURL: 'http://127.0.0.1:9',
                apiKeyEnv: 'NANO_TEST_KEY',
                models: [{ id: 'main-model', contextWindow: 100000 }],
              },
            },
          },
        },
        { insert: [{ id: 'hot-apply-fixture', name: join(home, 'fixture.mjs') }] },
      ]);
      client = new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' } });
      registerNoopTaskHosts(client);
      await client.rpc.request('initialize', {
        protocol: 1,
        agents: [config],
        bindings: [binding],
        workerCatalog: initialCatalog,
        registeredDshModels: [{ name: 'fixture:main-model', provider: 'fixture', model: 'main-model' }],
      });
      await client.rpc.request('session.ensure', binding);

      const submit = async (id: string, text: string, marker: string) => {
        await client!.rpc.request('session.submit', {
          sessionId: binding.sessionId,
          inputId: id,
          mode: 'followup',
          content: [{ type: 'text', text }],
          source: { kind: 'human', actorId: 'owner', channel: 'test', messageId: id },
        });
        await expect
          .poll(async () => (await readFile(join(home, 'requests.jsonl'), 'utf8').catch(() => '')).includes(marker), {
            timeout: 10000,
          })
          .toBe(true);
      };

      await submit('m1', 'LIST_INITIAL', 'call-list-initial');
      const dump1 = await readFile(join(home, 'requests.jsonl'), 'utf8');
      expect(dump1).toContain('fixture:main-model');
      expect(dump1).not.toContain('claude-sonnet-4-6');

      // Hot-apply: enable claude at node level + clear and re-assign approval.reviewer without restarting runtime or session
      const updatedCatalog = initialCatalog.map(item =>
        item.runtime === 'claude' ? { ...item, enabled: true } : item,
      );
      await client.rpc.request('runtime.workers.catalog.updated', {
        workerCatalog: updatedCatalog,
        workerRuntimes: ['dsh', 'claude'],
      });
      await client.rpc.request('runtime.approval.reviewer.updated', { reviewer: null });
      await client.rpc.request('runtime.approval.reviewer.updated', {
        reviewer: { provider: 'fixture', model: 'main-model' },
      });

      await submit('m2', 'LIST_AFTER_HOT', 'call-list-hot');
      const dump2 = await readFile(join(home, 'requests.jsonl'), 'utf8');
      expect(dump2).toContain('claude-sonnet-4-6');
    } finally {
      if (client) {
        await client.shutdown().catch(() => {
          client!.process.kill('SIGKILL');
        });
      }
    }
  }, 30000);
});
