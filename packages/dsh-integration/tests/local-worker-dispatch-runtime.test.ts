import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkerRuntimeCatalogItem } from '@nano/product-contracts';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('local-worker real DSH runtime dispatch', () => {

  it('preserves static system+tools prefix across worker catalog refreshes, returns structured JSON rejections, and pins DSH worker model', async () => {
    const home = await makeTempDir('nano-worker-runtime-');
    let client: RuntimeClient | undefined;
    // Fixture LLM records every request's system, tools, model, and messages, and scripts deterministic tool calls.
    await writeFile(
      join(home, 'fixture.mjs'),
      `import { appendFile } from 'node:fs/promises';
      export const name = 'worker-dispatch-fixture';
      export const inject = ['llm'];
      let step = 0;
      export function apply(ctx) {
        ctx.on('llm/stream', async function*(o) {
          const modelId = typeof o.model === 'string' ? o.model : (o.model?.id ?? String(o.model));
          const delegateTool = (o.tools ?? []).find(t => t.name === 'delegate_worker');
          const toolNames = (o.tools ?? []).map(t => t.name);
          await appendFile(
            process.env.DSH_HOME + '/requests.jsonl',
            JSON.stringify({
              model: modelId,
              system: o.system ?? o.systemPrompt ?? '',
              delegateTool,
              toolNames,
              messages: o.messages,
            }) + '\\n',
          );
          const text = JSON.stringify(o.messages);
          // Child DSH worker turn simply returns a concise completion text.
          if (modelId === 'alt-model') {
            const reply = text.includes('FOLLOWUP_PIN') ? 'ALT_MODEL_FOLLOWUP_DONE' : 'ALT_MODEL_DONE';
            yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } };
            yield { type: 'finish', reason: { kind: 'stop' }, usage: { inputTokens: 10, outputTokens: 5 } };
            return;
          }
          step += 1;
          if (text.includes('TRIGGER_REJECT_CLAUDE') && !text.includes('worker_runtime_not_allowed')) {
            yield {
              type: 'block-end',
              index: 0,
              block: {
                type: 'tool-call',
                id: 'call-reject-1',
                name: 'delegate_worker',
                arguments: JSON.stringify({ action: 'start', label: 'Use claude', message: 'do work', runtime: 'claude' }),
              },
            };
            yield { type: 'finish', reason: { kind: 'tool-calls' }, usage: { inputTokens: 10, outputTokens: 5 } };
            return;
          }
          if (text.includes('TRIGGER_LIST_RUNTIMES') && !text.includes('call-list-1')) {
            yield {
              type: 'block-end',
              index: 0,
              block: {
                type: 'tool-call',
                id: 'call-list-1',
                name: 'delegate_worker',
                arguments: JSON.stringify({ action: 'list_runtimes', runtime: 'codex', search: '5.5' }),
              },
            };
            yield { type: 'finish', reason: { kind: 'tool-calls' }, usage: { inputTokens: 10, outputTokens: 5 } };
            return;
          }
          if (text.includes('TRIGGER_PIN_DSH') && !text.includes('call-pin-1')) {
            yield {
              type: 'block-end',
              index: 0,
              block: {
                type: 'tool-call',
                id: 'call-pin-1',
                name: 'delegate_worker',
                arguments: JSON.stringify({ action: 'start', label: 'Run alt', message: 'run with alt', runtime: 'dsh', model: 'fixture:alt-model' }),
              },
            };
            yield { type: 'finish', reason: { kind: 'tool-calls' }, usage: { inputTokens: 10, outputTokens: 5 } };
            return;
          }
          const sendMatch = text.match(/TRIGGER_SEND_WORKER:([a-zA-Z0-9_-]+)/);
          if (sendMatch && !text.includes('call-send-pin-1')) {
            yield {
              type: 'block-end',
              index: 0,
              block: {
                type: 'tool-call',
                id: 'call-send-pin-1',
                name: 'delegate_worker',
                arguments: JSON.stringify({ action: 'send', worker_id: sendMatch[1], message: 'FOLLOWUP_PIN' }),
              },
            };
            yield { type: 'finish', reason: { kind: 'tool-calls' }, usage: { inputTokens: 10, outputTokens: 5 } };
            return;
          }
          if (text.includes('TRIGGER_REJECT_CODEX') && !text.includes('call-reject-codex-1')) {
            yield {
              type: 'block-end',
              index: 0,
              block: {
                type: 'tool-call',
                id: 'call-reject-codex-1',
                name: 'delegate_worker',
                arguments: JSON.stringify({ action: 'start', label: 'Use codex after shrink', message: 'do work', runtime: 'codex' }),
              },
            };
            yield { type: 'finish', reason: { kind: 'tool-calls' }, usage: { inputTokens: 10, outputTokens: 5 } };
            return;
          }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ACK_' + step } };
          yield { type: 'finish', reason: { kind: 'stop' }, usage: { inputTokens: 10, outputTokens: 5 } };
        });
      }`,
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
        models: [
          { id: 'fixture:main-model', is_default: true },
          { id: 'fixture:alt-model' },
        ],
        checked_at: '2026-12-01T00:00:00.000Z',
      },
      {
        runtime: 'codex',
        enabled: true,
        available: true,
        resolved_path: '/bin/codex',
        detail: 'Found',
        model_probe_status: 'ready',
        default_model: 'gpt-5.4',
        models: [{ id: 'gpt-5.4', is_default: true }],
        checked_at: '2026-12-01T00:00:00.000Z',
      },
    ];
    const registeredDshModels = [
      { name: 'fixture:main-model', provider: 'fixture', model: 'main-model', display_name: 'Main' },
      { name: 'fixture:alt-model', provider: 'fixture', model: 'alt-model', display_name: 'Alt' },
      { name: 'fixture:third-model', provider: 'fixture', model: 'third-model', display_name: 'Third' },
    ];
    const config = {
      agentId: 'g1',
      revision: '1',
      mode: 'global' as const,
      provider: 'fixture',
      model: 'main-model',
      displayName: 'Global One',
      workerRuntime: 'dsh' as const,
      workerRuntimes: ['dsh' as const, 'codex' as const],
      workerPolicy: null as { allowed_runtimes: ('dsh' | 'codex')[]; default_runtime: 'dsh' | 'codex' } | null,
      features: { intelligent_ui: false, task_graph: false, memory_curation: true, skill_creation: false },
      toolAllowlist: ['read'],
    };
    const binding = {
      sessionId: 'global-g1',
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
                models: [
                  { id: 'main-model', contextWindow: 100000 },
                  { id: 'alt-model', contextWindow: 100000 },
                  { id: 'third-model', contextWindow: 100000 },
                ],
              },
            },
          },
        },
        { insert: [{ id: 'worker-dispatch-fixture', name: join(home, 'fixture.mjs') }] },
      ]);
      client = new RuntimeClient({
        home,
        cwd: home,
        env: { NANO_TEST_KEY: 'fixture' },
      });
      registerNoopTaskHosts(client);
      await client.rpc.request('initialize', {
        protocol: 1,
        agents: [config],
        bindings: [binding],
        workerCatalog: initialCatalog,
        registeredDshModels,
      });
      await client.rpc.request('session.ensure', binding);

      const submit = async (id: string, text: string) => {
        await client!.rpc.request('session.submit', {
          sessionId: binding.sessionId,
          inputId: id,
          mode: 'followup',
          content: [{ type: 'text', text }],
          source: { kind: 'human', actorId: 'owner', channel: 'test', messageId: id },
        });
        await expect
          .poll(async () => {
            const lookup = (await client!.rpc.request('session.lookup', {
              sessionId: binding.sessionId,
              inputId: id,
            })) as { terminal?: unknown };
            return Boolean(lookup.terminal);
          }, { timeout: 10000 })
          .toBe(true);
        const evidence = (await client!.rpc.request('session.lookup', {
          sessionId: binding.sessionId,
          inputId: id,
        })) as { terminal?: unknown };
        expect(evidence.terminal, JSON.stringify(evidence)).toMatchObject({ kind: 'completed' });
      };

      // Turn 1: trigger structured rejection for unauthorized 'claude'
      await submit('m1', 'TRIGGER_REJECT_CLAUDE');

      // Now update worker catalog with a brand-new codex model!
      await client.rpc.request('runtime.workers.catalog.updated', {
        workerCatalog: [
          initialCatalog[0]!,
          {
            ...initialCatalog[1]!,
            models: [{ id: 'gpt-5.4', is_default: true }, { id: 'gpt-5.5-preview' }],
          },
        ],
        registeredDshModels,
      });

      // Turn 2: discover refreshed gpt-5.5-preview on demand via delegate_worker(action="list_runtimes", search="5.5")
      await submit('m2-list', 'TRIGGER_LIST_RUNTIMES');
      // Turn 3: trigger DSH worker pinned to fixture:alt-model
      await submit('m2', 'TRIGGER_PIN_DSH');

      // Wait until the DSH child worker actually calls LLM with alt-model
      let rawReqs = '';
      try {
        await expect
          .poll(async () => {
            rawReqs = await readFile(join(home, 'requests.jsonl'), 'utf8');
            return rawReqs.includes('"model":"alt-model"');
          }, { timeout: 5000 })
          .toBe(true);
      } catch (err) {
        const parsed = rawReqs.trim().split('\n').filter(Boolean).map(l => {
          const r = JSON.parse(l);
          return { model: r.model, lastMsg: r.messages.at(-1) };
        });
        throw new Error(`alt-model not observed. Requests: ${JSON.stringify(parsed, null, 2)}`, { cause: err });
      }

      const requests = (await readFile(join(home, 'requests.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as { model: string; system: unknown; delegateTool: unknown; toolNames?: string[]; messages: unknown[] });

      const rootRequests = requests.filter(r => r.model === 'main-model');
      expect(rootRequests.length).toBeGreaterThanOrEqual(3);

      // 1. Static system prompt & delegate_worker tool schema remain BYTE-IDENTICAL across catalog refresh!
      const firstSystem = JSON.stringify(rootRequests[0]!.system);
      const firstTool = JSON.stringify(rootRequests[0]!.delegateTool);
      for (const req of rootRequests) {
        expect(JSON.stringify(req.system)).toBe(firstSystem);
        expect(JSON.stringify(req.delegateTool)).toBe(firstTool);
      }

      // 2. Dynamic runtime-context stays ultra-lean (NO flat models=[...] list); refreshed gpt-5.5-preview is discovered via list_runtimes!
      expect(firstSystem).not.toContain('gpt-5.5-preview');
      const lastRootMessages = JSON.stringify(rootRequests.at(-1)!.messages);
      expect(lastRootMessages).not.toContain('models=[');
      expect(lastRootMessages).toContain('delegate_worker(action=\\"list_runtimes\\")');
      expect(lastRootMessages).toContain('gpt-5.5-preview');
      // 3. Structured JSON rejection for claude appeared in tool result with available_workers
      expect(lastRootMessages).toContain('worker_runtime_not_allowed');
      expect(lastRootMessages).toContain('available_workers');

      // 4. Child DSH worker actually ran on alt-model AND remained an isolated work worker without Nano memory tools (F2)!
      const altRequests = requests.filter(r => r.model === 'alt-model');
      expect(altRequests.length).toBeGreaterThanOrEqual(1);
      expect(altRequests[0]!.toolNames ?? []).not.toContain('memory');
      expect(altRequests[0]!.toolNames ?? []).not.toContain('memory_maintenance');

      // Wait for subagent-settled wake-up to reach root with model=fixture:alt-model (AC-W2)
      let pinnedWorkerId = '';
      await expect
        .poll(async () => {
          const all = (await readFile(join(home, 'requests.jsonl'), 'utf8')).trim().split('\n').filter(Boolean);
          const rootDump = all
            .map(l => JSON.parse(l) as { model: string; messages: unknown[] })
            .filter(r => r.model === 'main-model')
            .map(r => JSON.stringify(r.messages))
            .join('\n');
          const match = rootDump.match(/\\"worker_id\\":\\"(worker-[a-f0-9]+)\\"/);
          if (match) pinnedWorkerId = match[1]!;
          return rootDump.includes('[Worker usage: model=fixture:alt-model');
        }, { timeout: 10000 })
        .toBe(true);
      expect(pinnedWorkerId).toMatch(/^worker-/);

      // 5. Parent revision & model change + workerPolicy shrink + full runtime restart:
      //    - Existing pinned DSH worker keeps pinned alt-model on follow-up send (NOT parent's new third-model) (PJ-W2)
      //    - New start on removed runtime 'codex' is rejected without killing existing worker (PJ-W2)
      const shrunkConfig = {
        ...config,
        revision: '2',
        model: 'third-model',
        workerPolicy: { allowed_runtimes: ['dsh' as const], default_runtime: 'dsh' as const },
      };
      expect(await client.rpc.request('configuration.apply', shrunkConfig)).toMatchObject({
        effective: true,
        revision: '2',
      });
      await client.shutdown();
      client = new RuntimeClient({
        home,
        cwd: home,
        env: { NANO_TEST_KEY: 'fixture' },
      });
      registerNoopTaskHosts(client);
      await client.rpc.request('initialize', {
        protocol: 1,
        agents: [shrunkConfig],
        bindings: [binding],
        workerCatalog: initialCatalog,
        registeredDshModels,
      });
      await client.rpc.request('session.ensure', binding);

      // Follow-up send to existing pinned DSH worker survives restart & revision change and keeps alt-model
      await submit('m3', `TRIGGER_SEND_WORKER:${pinnedWorkerId}`);
      await expect
        .poll(async () => {
          const all = await readFile(join(home, 'requests.jsonl'), 'utf8');
          const altCount = all
            .trim()
            .split('\n')
            .filter(Boolean)
            .map(l => JSON.parse(l) as { model: string; messages: unknown[] })
            .filter(r => r.model === 'alt-model' && JSON.stringify(r.messages).includes('FOLLOWUP_PIN')).length;
          return altCount >= 1;
        }, { timeout: 10000 })
        .toBe(true);

      // New start on removed runtime 'codex' is rejected after shrink, and DSH default reflects parent's new third-model (F3 + PJ-W2)
      await submit('m4', 'TRIGGER_REJECT_CODEX');
      const finalDump = await readFile(join(home, 'requests.jsonl'), 'utf8');
      expect(finalDump).toContain('call-reject-codex-1');
      expect(finalDump).toContain('is not allowed for this Agent or is disabled on this node.');
      expect(finalDump).toContain('fixture:third-model');
    } finally {
      if (client) {
        await client.shutdown().catch(() => {
          client!.process.kill('SIGKILL');
        });
      }
    }
  }, 30000);
});
