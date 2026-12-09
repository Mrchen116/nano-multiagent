import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EvaluationChat } from '@nano/im-server/evaluation';
import {
  approvalDefaults,
  type AgentConfiguration,
  type EvaluationLimits,
} from '@nano/product-contracts';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import {
  NanoDolphinBenchController,
  NanoHaloEvaluationController,
  NanoMemoryCandidate,
} from '../lib/evaluation.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '..', '..', '..');
const BUILTIN_SKILLS_ROOT = join(REPO_ROOT, 'packages', 'personal-assistant', 'assets', 'skills');

const HIDDEN_INFRA_TOOLS = ['external_credential', 'dynamic_mcp'] as const;

const LIMITS: EvaluationLimits = {
  maxModelCalls: 8,
  maxOutputTokens: 2048,
  timeoutMs: 30_000,
};

async function writeMockLlmPlugin(root: string, recordPath?: string): Promise<string> {
  const path = join(root, 'mock-llm-visibility.mjs');
  await writeFile(
    path,
    `
import { appendFileSync } from 'node:fs';
export const name = 'mock-llm-visibility';
export const inject = ['llm'];
export function apply(ctx) {
  ctx.on('llm/stream', async function* (request) {
    ${
      recordPath
        ? `appendFileSync(${JSON.stringify(recordPath)}, JSON.stringify({
            sessionId: request.sessionId,
            toolNames: (request.tools || []).map(t => t.name),
            messages: request.messages,
          }) + '\\n');`
        : ''
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Acknowledged.' } };
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }, { prepend: true });
}
`,
    'utf8',
  );
  return path;
}

async function readJsonLines(path: string): Promise<Record<string, unknown>[]> {
  const raw = await readFile(path, 'utf8');
  return raw
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>);
}

function extractToolNames(row: Record<string, unknown>): string[] {
  if (Array.isArray(row.toolNames)) return row.toolNames.map(String);
  if (Array.isArray(row.tools)) {
    return row.tools
      .map(item => (item && typeof item === 'object' ? String((item as { name?: unknown }).name ?? '') : ''))
      .filter(Boolean);
  }
  return [];
}

async function saveEvidence(name: string, srcPath: string): Promise<void> {
  const outDir = process.env.NANO_EVAL_EVIDENCE_DIR;
  if (!outDir) return;
  await mkdir(outDir, { recursive: true });
  await copyFile(srcPath, join(outDir, name));
}

function assertHiddenToolsAbsent(rows: Record<string, unknown>[]): void {
  expect(rows.length).toBeGreaterThanOrEqual(1);
  for (const row of rows) {
    const names = extractToolNames(row);
    expect(names.length).toBeGreaterThan(0);
    for (const hidden of HIDDEN_INFRA_TOOLS) expect(names).not.toContain(hidden);
    expect(JSON.stringify(row.messages ?? [])).not.toContain('tool-removal');
  }
}

function fixtureProviderPatch() {
  if (!process.env.NANO_EVAL_API_KEY) process.env.NANO_EVAL_API_KEY = 'fixture-key';
  return {
    id: 'llm-pi-ai',
    config: {
      providers: {
        fixture: {
          api: 'anthropic-messages',
          baseURL: 'http://127.0.0.1:1',
          apiKeyEnv: 'NANO_EVAL_API_KEY',
          models: [{ id: 'test', contextWindow: 128_000, maxTokens: 4096 }],
        },
      },
    },
  };
}

function createMinimalEvaluationProduct(options: {
  directory: string;
  nodeId: string;
  startTime: number;
  chatSnapshot?: string;
  configuration: { agentId: string; personal?: { ownerId: string; bindingId: string; conversationId: string } };
  binding: { sessionId: string; agentId: string; ownerId: string; conversationId: string; revision: string; cwd: string };
  runtime: { request: (method: string, payload: unknown) => Promise<unknown> };
  deliver: (text: string) => Promise<void>;
}) {
  const { ownerId, bindingId, conversationId } = options.configuration.personal!;
  const chat = new EvaluationChat({
    path: join(options.directory, 'chat.sqlite'),
    snapshot: options.chatSnapshot,
    nodeId: options.nodeId,
    agentId: options.configuration.agentId,
    ownerId,
    bindingId,
    conversationId,
    rootSessionId: options.binding.sessionId,
    startTime: options.startTime,
  });
  return {
    importSession: (session: Parameters<EvaluationChat['importSession']>[0]) => chat.importSession(session),
    snapshot: (path: string) => chat.snapshot(path),
    async submit(question: { id: string; text: string; date: string }) {
      const inputId = `q-${question.id}-${randomUUID().slice(0, 6)}`;
      await options.runtime.request('session.ensure', options.binding);
      await options.runtime.request('session.submit', {
        sessionId: options.binding.sessionId,
        inputId,
        mode: 'followup',
        content: [{ type: 'text', text: question.text }],
        source: { kind: 'human', actorId: ownerId, channel: 'web', messageId: inputId },
      });
      await options.deliver('Acknowledged.');
      return inputId;
    },
    call: async () => ({ ok: true }),
    taskContext: {
      prepare: async () => ({ messages: [], revoked: [] }),
      commit: async () => ({ confirmed: [] }),
    },
    close: async () => {
      chat.close();
    },
  };
}

describe('Evaluation sandbox tool visibility vs production fixedTools invariant', () => {
  it('hides external_credential and dynamic_mcp across halo, dolphinbench, and memory answer sandboxes without tool-removal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'eval-tool-vis-'));
    try {
      const mockLlmPath = await writeMockLlmPlugin(root);
      const mockPatch = [
        fixtureProviderPatch(),
        { insert: [{ id: 'mock-llm-visibility', name: mockLlmPath, config: {} }] },
      ];

      // 1. halo-runtime (shared by prospective, halo, triggerbench, pa_owner_boundary)
      const haloDir = join(root, 'halo');
      const haloIdentity = {
        agentId: 'pa_vis_halo',
        ownerId: 'owner_vis',
        nodeId: 'node_vis',
        bindingId: 'bind_vis',
        conversationId: 'conv_vis',
        rootSessionId: randomUUID(),
      };
      const haloController = new NanoHaloEvaluationController({
        provider: 'fixture',
        model: 'test',
        providerPatch: mockPatch,
        builtinSkillsRoot: BUILTIN_SKILLS_ROOT,
        timeZone: 'UTC',
        approvalMode: 'mock-skip',
        includeHaloMcpTools: false,
        saveRawRequests: true,
        createProduct: () => ({
          call: async () => ({ ok: true }),
          taskContext: {
            prepare: async () => ({ messages: [], revoked: [] }),
            commit: async () => ({ confirmed: [] }),
          },
          close: async () => {},
        }),
      });
      const haloSandbox = await haloController.startSandbox({
        stage: 'lifecycle',
        directory: haloDir,
        identity: haloIdentity,
        initialLogicalNowMs: Date.parse('2026-06-01T08:00:00Z'),
        limits: LIMITS,
        includeMcpTools: false,
      });
      try {
        await haloSandbox.client.rpc.request('session.ensure', haloSandbox.binding);
        await haloSandbox.client.rpc.request('session.submit', {
          sessionId: haloIdentity.rootSessionId,
          inputId: 'msg-halo-1',
          mode: 'followup',
          content: [{ type: 'text', text: 'Hello sandbox.' }],
          source: { kind: 'human', actorId: haloIdentity.ownerId, channel: 'web', messageId: 'msg-halo-1' },
        });
        await haloSandbox.idle();
        await saveEvidence('halo-requests.jsonl', join(haloSandbox.audit, 'requests.jsonl'));
        const haloRows = await readJsonLines(join(haloSandbox.audit, 'requests.jsonl'));
        assertHiddenToolsAbsent(haloRows);
      } finally {
        await haloSandbox.close();
      }

      // 2. dolphinbench-runtime (saveRawRequests: true must record tools[] and omit hidden infra tools)
      const dbDir = join(root, 'dolphinbench');
      const stubMcpPath = join(root, 'stub-mcp.mjs');
      await writeFile(
        stubMcpPath,
        `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', line => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '1.0.0' } } }) + '\\n');
  } else if (req.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'stub_ping', description: 'Ping', inputSchema: { type: 'object', properties: {} } }] } }) + '\\n');
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: 'ok' }] } }) + '\\n');
  }
});
`,
        'utf8',
      );
      const dbController = new NanoDolphinBenchController({
        provider: 'fixture',
        model: 'test',
        providerPatch: mockPatch,
        builtinSkillsRoot: BUILTIN_SKILLS_ROOT,
        timeZone: 'UTC',
        approvalMode: 'none',
        mcpToolNames: ['stub_ping'],
        saveRawRequests: true,
        createProduct: opts => createMinimalEvaluationProduct(opts),
      });
      try {
        await dbController.openIngestion(dbDir, Date.parse('2026-06-01T08:00:00Z'), LIMITS);
        const ingestRes = await dbController.ingestSession({
          sessionId: 'db-s1',
          windowIndex: 0,
          date: '2026-06-01',
          timestampMs: Date.parse('2026-06-01T09:00:00Z'),
          datedMessage: 'Hello dolphinbench.',
          apps: { command: process.execPath, args: [stubMcpPath], env: {} },
          limits: LIMITS,
        });
        expect(ingestRes.status).toBe('completed');
        await saveEvidence('dolphinbench-requests.jsonl', join(dbDir, 'requests.jsonl'));
        const dbRows = await readJsonLines(join(dbDir, 'requests.jsonl'));
        expect(dbRows.every(row => Array.isArray(row.tools))).toBe(true);
        expect(extractToolNames(dbRows[0]!)).toContain('stub_ping');
        assertHiddenToolsAbsent(dbRows);
      } finally {
        await dbController.closeIngestion();
      }

      // 3. memory evaluation/runtime.ts (answer stage via real 0-call prepare -> cold answer)
      const memRoot = join(root, 'memory');
      const memCandidate = new NanoMemoryCandidate({
        id: 'mem-vis-test',
        root: memRoot,
        provider: 'fixture',
        model: 'test',
        providerPatch: mockPatch,
        builtinSkillsRoot: BUILTIN_SKILLS_ROOT,
        allowModelCalls: true,
        createProduct: opts => createMinimalEvaluationProduct(opts),
      });
      const prepared = await memCandidate.prepare(
        {
          caseKey: 'vis-mem',
          sessions: [
            {
              id: 's1',
              date: '2026/06/01',
              timestamp: Date.parse('2026-06-01T08:00:00Z'),
              turns: [{ role: 'user', content: 'Remember I like green tea.' }],
            },
          ],
        },
        LIMITS,
      );
      expect(prepared.status, JSON.stringify(prepared)).toBe('ready');
      if (prepared.status !== 'ready') throw new Error(JSON.stringify(prepared));
      const ans = await memCandidate.answer(
        prepared.preparedRef,
        { id: 'q1', text: 'What tea do I like?', date: '2026/06/02' },
        LIMITS,
      );
      expect(ans.status, JSON.stringify(ans)).toBe('completed');
      const ansAudit = JSON.parse(await readFile(ans.evidenceRef!, 'utf8')) as { requests: string };
      await saveEvidence('memory-answer-requests.jsonl', ansAudit.requests);
      const memRows = await readJsonLines(ansAudit.requests);
      assertHiddenToolsAbsent(memRows);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('preserves external_credential and dynamic_mcp on production root sessions without evaluation plugins', async () => {
    const root = await mkdtemp(join(tmpdir(), 'prod-fixed-tools-'));
    const home = join(root, 'home');
    const workspace = join(root, 'workspace');
    const callsPath = join(root, 'prod-calls.jsonl');
    await mkdir(home, { recursive: true });
    await mkdir(workspace, { recursive: true });
    const mockLlmPath = await writeMockLlmPlugin(root, callsPath);
    await prepareProfile(home, [
      fixtureProviderPatch(),
      { insert: [{ id: 'mock-llm-visibility', name: mockLlmPath, config: {} }] },
    ]);
    const client = new RuntimeClient({
      home,
      cwd: workspace,
      env: { ...process.env, NANO_EVAL_API_KEY: 'fixture-key' },
    });
    client.rpc.handle('product.call', async () => ({ ok: true }));
    client.rpc.handle('product.task_context.prepare', async () => ({ messages: [], revoked: [] }));
    client.rpc.handle('product.task_context.commit', async () => ({ confirmed: [] }));
    client.rpc.handle('knowledge.role.workspace', async () => ({ workspace }));
    try {
      const config: AgentConfiguration = {
        agentId: 'pa_prod_vis',
        revision: '1',
        workspace,
        mode: 'global',
        provider: 'fixture',
        model: 'test',
        personal: { bindingId: 'b_prod', ownerId: 'u_prod', conversationId: 'c_prod', epoch: 1 },
        skillRoots: [{ path: BUILTIN_SKILLS_ROOT, source: 'builtin' }],
        features: { task_graph: false, dreaming: false, proactive_planning: false, cron_scheduling: false, heartbeat: false },
        toolAllowlist: ['read', 'inbox', 'send_message'],
        approval: { ...approvalDefaults, enabled: false, globalRoot: workspace },
        knowledge: { memoryMode: 'document' },
      };
      const binding = {
        sessionId: 'sess_prod_vis',
        agentId: config.agentId,
        ownerId: 'u_prod',
        conversationId: 'c_prod',
        revision: '1',
        cwd: workspace,
      };
      await client.rpc.request('initialize', { protocol: 1, agents: [config], bindings: [binding] });
      await client.rpc.request('session.ensure', binding);
      await client.rpc.request('session.submit', {
        sessionId: binding.sessionId,
        inputId: 'prod-msg-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'Check production tools.' }],
        source: { kind: 'human', actorId: 'u_prod', channel: 'web', messageId: 'prod-msg-1' },
      });
      await expect
        .poll(async () => (await client.rpc.request('session.lookup', { sessionId: binding.sessionId, inputId: 'prod-msg-1' }) as { terminal?: unknown }).terminal)
        .toBeTruthy();

      await saveEvidence('production-calls.jsonl', callsPath);
      const prodRows = await readJsonLines(callsPath);
      expect(prodRows.length).toBeGreaterThanOrEqual(1);
      const names = extractToolNames(prodRows[0]!);
      for (const fixed of HIDDEN_INFRA_TOOLS) {
        expect(names).toContain(fixed);
      }
    } finally {
      await client.shutdown().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});
