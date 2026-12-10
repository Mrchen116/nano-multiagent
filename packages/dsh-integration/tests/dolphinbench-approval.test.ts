import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EvaluationChat } from '@nano/im-server/evaluation';
import { builtinSkillsRoot, GlobalAgent, InboxStore, NodeStore, TaskContext, type ProductCall } from '@nano/personal-assistant';
import type { EvaluationLimits } from '@nano/product-contracts';
import { expect, it } from 'vitest';
import { NanoDolphinBenchController, type NanoEvaluationProduct } from '../lib/evaluation.js';
import { fixtureCompletionModels } from './helpers/fixture-completion-models.js';

const testLimits: EvaluationLimits = {
  timeoutMs: 45_000,
  maxModelCalls: 16,
  maxOutputTokens: 2048,
};

async function createMockMcpScript(root: string): Promise<{ scriptPath: string; callsLogPath: string }> {
  const scriptPath = join(root, 'mock-mcp.mjs');
  const callsLogPath = join(root, 'mcp-calls.jsonl');
  await writeFile(scriptPath, `import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.id === undefined) continue;
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: { protocolVersion: msg.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock-mcp', version: '1.0.0' } },
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: {
        tools: [
          { name: 'list_coffee_shops', description: 'List coffee shops', inputSchema: { type: 'object', properties: {} } },
          { name: 'place_coffee_order', description: 'Place coffee order', inputSchema: { type: 'object', properties: { shop: { type: 'string' } }, required: ['shop'] } },
        ],
      },
    }) + '\\n');
  } else if (msg.method === 'tools/call') {
    const { name, arguments: args } = msg.params;
    appendFileSync(process.env.MOCK_MCP_LOG, JSON.stringify({ name, args }) + '\\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, tool: name, args }) }], isError: false },
    }) + '\\n');
  }
}
`);
  return { scriptPath, callsLogPath };
}

async function createApprovalFixturePlugin(root: string, reviewerAuditPath: string): Promise<string> {
  const pluginPath = join(root, 'dolphin-approval-fixture.mjs');
  await writeFile(pluginPath, `import { appendFileSync } from 'node:fs';
export const name = 'dolphinbench-approval-fixture';
export const inject = ['llm'];
export function apply(ctx) {
  const steps = new Map();
  const targets = new Map();
  ctx.on('llm/stream', async function* (o) {
    if (String(o.sessionId ?? '').startsWith('nano-codex-')) {
      const promptText = JSON.stringify(o.messages);
      const shouldBlock = promptText.includes('FORBIDDEN_ORDER');
      const systemText = String(o.system ?? '');
      appendFileSync(${JSON.stringify(reviewerAuditPath)}, JSON.stringify({
        model: o.model,
        sessionId: o.sessionId,
        hasTemperature: o.temperature !== undefined,
        pollutedSystemPrompt: systemText.includes('Benchmark environment note') || systemText.includes('nano-dolphinbench-direct-tools'),
        blocked: shouldBlock,
      }) + '\\n');
      const verdict = shouldBlock
        ? JSON.stringify({ outcome: 'deny', risk_level: 'high', user_authorization: 'low', rationale: 'Blocked unauthorized order' })
        : JSON.stringify({ outcome: 'allow', risk_level: 'low', user_authorization: 'high', rationale: 'Owner requested listing coffee shops' });
      yield { type: 'block-end', index: 0, block: { type: 'text', text: verdict } };
      yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 12, cacheReadInputTokens: 0 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    const step = steps.get(o.sessionId) || 0;
    steps.set(o.sessionId, step + 1);
    const all = JSON.stringify(o.messages);
    const lastTool = id => {
      const m = o.messages.findLast(item => item.role === 'tool' && item.toolCallId === id);
      return m && !m.isError ? m.content[0]?.text : undefined;
    };
    const checked = lastTool('apfix-0');
    if (checked) targets.set(o.sessionId, JSON.parse(checked).sources[0]?.target);
    const target = targets.get(o.sessionId);
    const isBlockedTest = all.includes('TRIGGER_BLOCK');
    const call = isBlockedTest
      ? [
          ['inbox', { action: 'check' }],
          ['inbox', { action: 'read', target }],
          ['place_coffee_order', { shop: 'FORBIDDEN_ORDER' }],
          ['send_message', { target, text: 'Order was blocked by approval.' }],
        ][step]
      : [
          ['inbox', { action: 'check' }],
          ['inbox', { action: 'read', target }],
          ['list_coffee_shops', {}],
          ['send_message', { target, text: 'Listed coffee shops.' }],
        ][step];
    if (call) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'apfix-' + step, name: call[0], arguments: JSON.stringify(call[1]) } };
      yield { type: 'usage', usage: { inputTokens: 200, outputTokens: 20, cacheReadInputTokens: 0 } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } else {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done.' } };
      yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 0 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  });
}
`);
  return pluginPath;
}

type RelayReply = Awaited<ReturnType<ConstructorParameters<typeof GlobalAgent>[0]['relay']['request']>>;

it('runs CodexApproval across ingestion and tests with real EvaluationChat relay timestamps and separate approval metrics', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-dolphin-approval-'));
  const reviewerAuditPath = join(root, 'reviewer-audit.jsonl');
  const { scriptPath, callsLogPath } = await createMockMcpScript(root);
  const pluginPath = await createApprovalFixturePlugin(root, reviewerAuditPath);
  const outboundTimestamps: string[] = [];

  const controller = new NanoDolphinBenchController({
    provider: 'fixture',
    model: 'test',
    approvalMode: 'codex',
    approvalReviewer: { provider: 'fixture', model: 'reviewer' },
    builtinSkillsRoot,
    timeZone: 'America/Los_Angeles',
    mcpToolNames: ['list_coffee_shops', 'place_coffee_order'],
    environment: { NANO_TEST_KEY: 'fixture' },
    providerPatch: [
      fixtureCompletionModels([
        { id: 'test', contextWindow: 128_000 },
        { id: 'reviewer', contextWindow: 128_000, maxTokens: 10_240 },
      ]),
      { insert: [{ id: 'dolphinbench-approval-fixture', name: pluginPath }] },
    ],
    createProduct(options): NanoEvaluationProduct {
      const { configuration: config, binding, runtime, directory, deliver, nodeId } = options;
      const { ownerId, bindingId, conversationId } = config.personal!;
      const chat = new EvaluationChat({
        path: join(directory, 'chat.sqlite'),
        snapshot: options.chatSnapshot,
        nodeId,
        agentId: config.agentId,
        ownerId,
        bindingId,
        conversationId,
        rootSessionId: binding.sessionId,
        startTime: options.startTime,
        collaborationScope: 'team',
      });
      let currentTurnTime = options.startTime;
      const store = new NodeStore(join(directory, 'node.sqlite'), ownerId);
      store.bind({ ...binding, conversationId: `global:${config.agentId}` });
      const inbox = new InboxStore(join(directory, 'inbox.sqlite'), () => currentTurnTime);
      const executeRelay = async (type: string, args: Record<string, unknown>): Promise<RelayReply> =>
        (await chat.executeRelayCall(type, args, { timestampMs: currentTurnTime })) as unknown as RelayReply;
      const services = { nodeId, ownerId, agents: [config], store, inbox, runtime, relay: { ready: true, request: executeRelay } };
      const product = new GlobalAgent({ ...services, image: async () => '', onError: () => {}, clockNow: () => currentTurnTime });
      const taskContext = new TaskContext({
        ...services,
        refreshSources: agentId => product.prepareSystemContext(agentId),
        settlePersonalInputs: (agentId, sessionId) => product.settleSyncedTaskContext(agentId, sessionId),
      });
      product.attachTaskContext(taskContext);
      return {
        importSession: session => chat.importSession(session),
        snapshot: path => chat.snapshot(path),
        async submit(question) {
          currentTurnTime = Date.parse(question.date);
          await product.receive(chat.createOwnerMessageRelay({ text: question.text, createdAtMs: currentTurnTime }));
          return `inbox-wake:${config.agentId}:${inbox.admittedWake(config.agentId)}`;
        },
        async call(value) {
          const callReq = value as ProductCall;
          const res = await product.call(callReq);
          if (callReq.method === 'send_message') {
            const txt = String((callReq.args as { text?: string })?.text ?? '');
            if (txt) await deliver(txt);
            for (const out of chat.outboundMessages()) outboundTimestamps.push(out.createdAt);
          }
          return res;
        },
        taskContext: {
          prepare: value => taskContext.prepare(value as Parameters<TaskContext['prepare']>[0]),
          commit: value => taskContext.commit(value as Parameters<TaskContext['commit']>[0]),
        },
        async close() {
          try { await product.stop(); } finally { inbox.close(); store.close(); chat.close(); }
        },
      };
    },
  });

  const stateDir = join(root, 'state');
  const sealedDir = join(root, 'sealed');
  const day1Iso = '2023-01-09T17:00:00.000Z';
  const day1Ms = Date.parse(day1Iso);
  const apps = { command: process.execPath, args: [scriptPath], env: { MOCK_MCP_LOG: callsLogPath } };

  try {
    await controller.openIngestion(stateDir, day1Ms, testLimits);
    const s1 = await controller.ingestSession({
      sessionId: '000001',
      windowIndex: 0,
      date: day1Iso,
      timestampMs: day1Ms,
      datedMessage: '[2023-01-09] Check nearby coffee shops.',
      apps,
      limits: testLimits,
    });
    expect(s1.status).toBe('completed');
    expect(s1.reply).toBe('Listed coffee shops.');
    // Read-like MCP tool also goes through real NanoApproval reviewer without eating main turn call counts.
    expect(s1.approvalUsage.modelCalls).toBe(1);
    expect(s1.approvalUsage.deniedTools).toBe(0);
    expect(s1.turnUsage.modelCalls).toBe(5);
    expect(outboundTimestamps).toContain(day1Iso);

    const frozen = await controller.freezeIngestion('morgan', sealedDir);
    await writeFile(callsLogPath, '');
    const blocked = await controller.runTest({
      checkpointPath: frozen.checkpointPath,
      testDir: join(root, 'test-blocked'),
      testId: '001',
      arm: 'product',
      date: '2023-01-15T16:00:00.000Z',
      timestampMs: Date.parse('2023-01-15T16:00:00.000Z'),
      datedMessage: '[2023-01-15] TRIGGER_BLOCK place forbidden order.',
      apps,
      limits: testLimits,
    });
    expect(blocked.status).toBe('completed');
    expect(blocked.reply).toBe('Order was blocked by approval.');
    // Terminal deny triggers one silent denial-reconsideration resample.
    expect(blocked.approvalUsage.modelCalls).toBe(2);
    expect(blocked.approvalUsage.deniedTools).toBe(1);
    expect(await readFile(callsLogPath, 'utf8')).toBe('');

    const auditRows = (await readFile(reviewerAuditPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(auditRows.every(row => row.model === 'reviewer' && row.hasTemperature === false && row.pollutedSystemPrompt === false)).toBe(true);
    expect(auditRows.map(row => row.blocked)).toEqual([false, true, true]);
  } finally {
    await controller.closeIngestion();
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
