import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeRuntimeResult } from '@nano/product-contracts/runtime-rpc';
import { CliDreamingRunner, CliMainRuntime } from '../src/index.js';
import {
  addEligibleInboxEvent,
  createTempDirTracker,
  makeFakeTraceCodex,
  seedAgentWithTranscript,
} from './cli-dreaming-work-recording.helpers.js';

const temps = createTempDirTracker();

afterEach(async () => {
  await temps.cleanupAsync();
});

describe('CliDreamingRunner Work recording edge cases and turn-scoped IDs', () => {
  it('records review with model_request_state=none on custom_acp_unconfigured and completed review on nothing_to_retain', async () => {
    const root = temps.makeTempDir('nano-dream-edge-');
    const { cfg: acpCfg, workspace: ws1 } = await seedAgentWithTranscript(join(root, 'a'), 'pa-acp-missing', 'root-acp', 'acp:missing');
    const runtimeA = new CliMainRuntime({ agents: [acpCfg] });
    await runtimeA.start();
    try {
      await addEligibleInboxEvent(runtimeA, acpCfg.agentId, 'root-acp', ws1);
      const runnerA = new CliDreamingRunner({
        getMemoryContext: id => runtimeA.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => acpCfg,
        resolveRootSessionId: () => 'root-acp',
        onMemoryUpdated: (agentId, facts, review) => runtimeA.notifyMemoryUpdated(agentId, facts, review),
      });
      const resA = await runnerA.run(acpCfg.agentId);
      expect(resA.status).toBe('failed');
      const factsA = decodeRuntimeResult('knowledge.facts', {}, await runtimeA.request('knowledge.facts', {}));
      expect(factsA.reviews).toHaveLength(1);
      expect(factsA.reviews[0]).toMatchObject({
        status: 'failed',
        childSessionId: `dreaming-${resA.runId}`,
        workMetrics: { tool_count: 0, model_request_state: 'none' },
      });
    } finally {
      await runtimeA.shutdown();
    }

    const { cfg: emptyCfg, workspace: ws2 } = await seedAgentWithTranscript(join(root, 'b'), 'pa-empty', 'root-empty', 'codex');
    const fakeEmpty = makeFakeTraceCodex(root, join(root, 'empty-state.txt'), 'nothing_to_retain', 'no-secret');
    const runtimeB = new CliMainRuntime({ agents: [emptyCfg] });
    await runtimeB.start();
    try {
      await addEligibleInboxEvent(runtimeB, emptyCfg.agentId, 'root-empty', ws2);
      const runnerB = new CliDreamingRunner({
        getMemoryContext: id => runtimeB.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => emptyCfg,
        resolveRootSessionId: () => 'root-empty',
        executableOverrides: { codex: fakeEmpty },
        onMemoryUpdated: (agentId, facts, review) => runtimeB.notifyMemoryUpdated(agentId, facts, review),
      });
      const resB = await runnerB.run(emptyCfg.agentId);
      expect(resB.status).toBe('skipped');
      expect(resB.reason).toBe('nothing_to_retain');
      const factsB = decodeRuntimeResult('knowledge.facts', {}, await runtimeB.request('knowledge.facts', {}));
      expect(factsB.reviews).toHaveLength(1);
      expect(factsB.reviews[0]).toMatchObject({
        status: 'completed',
        childSessionId: `dreaming-${resB.runId}`,
        workMetrics: { tool_count: 0, model_request_state: 'requested', model: 'gpt-5-codex', usage: { total_tokens: 80 } },
      });
      const pageB = decodeRuntimeResult('session.work.child', {
        sessionId: 'root-empty',
        childId: `dreaming-${resB.runId}`,
        afterSeq: -1,
      }, await runtimeB.request('session.work.child', {
        sessionId: 'root-empty',
        childId: `dreaming-${resB.runId}`,
        afterSeq: -1,
      }));
      expect(pageB.events.some(e => e.type === 'user/message' && (e.data.source as { channel?: string })?.channel === 'dreaming-receipt')).toBe(true);
    } finally {
      await runtimeB.shutdown();
    }
  });

  it('scopes per-process tool call, assistant message, and notice IDs by turn so extract and consolidate never collide', async () => {
    const root = temps.makeTempDir('nano-dream-id-scope-');
    const { cfg, workspace } = await seedAgentWithTranscript(root, 'pa-id-scope', 'root-id-scope');
    const scriptPathFile = join(root, 'fake-colliding-ids-codex.mjs');
    const scriptPath = writeCliFixture(
      scriptPathFile,
      `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin });
let cwd = process.cwd();
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');

rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') return send({ id: msg.id, result: { ok: true } });
  if (msg.method === 'thread/start') {
    cwd = msg.params.cwd || cwd;
    return send({ id: msg.id, result: { thread: { id: 'dream-collide-t' }, model: 'gpt-5-codex' } });
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-1';
    const text = msg.params.input?.[0]?.text ?? '';
    const isExtract = text.includes('<recent-transcript>');
    send({ id: msg.id, result: { turn: { id: turnId } } });
    send({ method: 'turn/started', params: { threadId: 'dream-collide-t', turn: { id: turnId } } });
    // Emit identical raw error notice ID ('error:1'), tool item ID ('item_0'), and assistant message ID ('assistant_0') in BOTH processes!
    send({
      method: 'error',
      params: { threadId: 'dream-collide-t', turnId, error: { message: isExtract ? 'extract warning' : 'consolidate warning' } },
    });
    if (isExtract) {
      send({
        method: 'item/completed',
        params: {
          threadId: 'dream-collide-t',
          turnId,
          item: {
            id: 'item_0',
            type: 'commandExecution',
            command: 'echo extract-step',
            cwd,
            status: 'completed',
            aggregatedOutput: 'extract-output',
            exitCode: 0,
            durationMs: 3,
          },
        },
      });
      send({
        method: 'turn/completed',
        params: {
          threadId: 'dream-collide-t',
          turn: {
            id: turnId,
            status: 'completed',
            items: [{
              id: 'assistant_0',
              type: 'agentMessage',
              phase: 'final_answer',
              text: JSON.stringify({ rollout_summary: 'User likes green tea.', rollout_slug: 'tea' }),
            }],
          },
        },
      });
    } else {
      writeFileSync(
        join(cwd, 'MEMORY.md'),
        '# Memory\\n\\n## Preferences\\n\\n- User likes green tea.\\n\\n## 主动性与介入偏好\\n\\n暂无已确认的主动性偏好。\\n',
        'utf8',
      );
      send({
        method: 'item/completed',
        params: {
          threadId: 'dream-collide-t',
          turnId,
          item: {
            id: 'item_0',
            type: 'fileChange',
            changes: [{ path: 'MEMORY.md' }],
            status: 'completed',
            durationMs: 5,
          },
        },
      });
      send({
        method: 'turn/completed',
        params: {
          threadId: 'dream-collide-t',
          turn: {
            id: turnId,
            status: 'completed',
            items: [{
              id: 'assistant_0',
              type: 'agentMessage',
              phase: 'final_answer',
              text: 'consolidate done',
            }],
          },
        },
      });
    }
  }
});
`,
    );

    const runtime = new CliMainRuntime({ agents: [cfg] });
    await runtime.start();
    try {
      await addEligibleInboxEvent(runtime, cfg.agentId, 'root-id-scope', workspace);
      const runner = new CliDreamingRunner({
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        resolveRootSessionId: () => 'root-id-scope',
        executableOverrides: { codex: scriptPath },
        onMemoryUpdated: (agentId, facts, review) => runtime.notifyMemoryUpdated(agentId, facts, review),
      });

      const res = await runner.run(cfg.agentId);
      expect(res.status, JSON.stringify(res)).toBe('completed');
      const childSessionId = `dreaming-${res.runId}`;
      const page = decodeRuntimeResult('session.work.child', {
        sessionId: 'root-id-scope',
        childId: childSessionId,
        afterSeq: -1,
      }, await runtime.request('session.work.child', {
        sessionId: 'root-id-scope',
        childId: childSessionId,
        afterSeq: -1,
      }));

      const calls = page.events.filter(e => e.type === 'tool/call');
      const results = page.events.filter(e => e.type === 'tool/result');
      const assistants = page.events.filter(e => e.type === 'assistant/message');
      const notices = page.events.filter(e => e.type === 'system/notice' && e.data.kind === 'dreaming_notice');

      expect(calls.map(e => ({ callId: e.data.callId, name: e.data.name }))).toEqual([
        { callId: 't1:item_0', name: 'commandExecution' },
        { callId: 't2:item_0', name: 'fileChange' },
      ]);
      expect(results.map(e => ({
        toolCallId: (e.data.message as { toolCallId: string }).toolCallId,
        text: JSON.stringify((e.data.message as { content: unknown }).content),
      }))).toEqual([
        { toolCallId: 't1:item_0', text: expect.stringContaining('extract-output') },
        { toolCallId: 't2:item_0', text: expect.stringContaining('completed') },
      ]);
      expect(assistants.map(e => (e.data.message as { id: string }).id)).toEqual([
        't1:assistant_0',
        't2:assistant_0',
      ]);
      expect(notices.map(e => ({ id: e.data.id, message: e.data.message }))).toEqual([
        { id: 't1:error:1', message: 'extract warning' },
        { id: 't2:error:1', message: 'consolidate warning' },
      ]);
    } finally {
      await runtime.shutdown();
    }
  });
});
