import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { decodeRuntimeResult } from '@nano/product-contracts/runtime-rpc';
import {
  CliDreamingRunner,
  CliMainRuntime,
  MemoryDocuments,
  SecretRedactionCore,
  createNodeDocumentFileSystem,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * Fake Codex CLI script that emits realistic tool calls (commandExecution / fileChange),
 * permission approval requests (to trigger `onReport`), assistant text, and token usage.
 * Modes:
 * - "succeed_with_repair": extract succeeds with a read tool, consolidate writes oversized MEMORY.md (triggers repair),
 *   repair fixes MEMORY.md cleanly.
 * - "fail_extract_after_tool": extract runs a tool, triggers a denied permission report, then fails with an error containing a secret.
 * - "nothing_to_retain": extract returns empty rollout_summary.
 */
function makeFakeTraceCodex(dir: string, stateFile: string, mode: string, secret: string): string {
  const scriptPath = join(dir, `fake-trace-codex-${mode}.mjs`);
  const script = `#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const stateFile = ${JSON.stringify(stateFile)};
const mode = ${JSON.stringify(mode)};
const secret = ${JSON.stringify(secret)};
const rl = createInterface({ input: process.stdin });
let cwd = process.cwd();
let turn = 0;
let pendingApproval = null;

function nextStep() {
  const n = existsSync(stateFile) ? Number(readFileSync(stateFile, 'utf8')) + 1 : 1;
  writeFileSync(stateFile, String(n), 'utf8');
  return n;
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

function finishTurn(turnId, status, items, errorMessage, tokens) {
  if (typeof tokens === 'number') {
    send({
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: 'dream-trace-thread',
        turnId,
        tokenUsage: { total: { totalTokens: tokens }, last: { totalTokens: tokens } },
      },
    });
  }
  send({
    method: 'turn/completed',
    params: {
      threadId: 'dream-trace-thread',
      turn: {
        id: turnId,
        status,
        items,
        ...(errorMessage ? { error: { message: errorMessage } } : {}),
      },
    },
  });
}

rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method && pendingApproval && msg.id === pendingApproval.id) {
    const cb = pendingApproval.cb;
    pendingApproval = null;
    cb(msg.result);
    return;
  }
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { ok: true } });
    return;
  }
  if (msg.method === 'thread/start') {
    cwd = msg.params.cwd || cwd;
    send({ id: msg.id, result: { thread: { id: 'dream-trace-thread' }, model: 'gpt-5-codex' } });
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-' + (++turn);
    const step = nextStep();
    const text = msg.params.input?.[0]?.text ?? '';
    send({ id: msg.id, result: { turn: { id: turnId } } });
    send({ method: 'turn/started', params: { threadId: 'dream-trace-thread', turn: { id: turnId } } });

    if (mode === 'fail_extract_after_tool') {
      send({
        method: 'item/started',
        params: {
          threadId: 'dream-trace-thread',
          turnId,
          item: { id: 'cmd-1', type: 'commandExecution', command: 'cat secret=' + secret, cwd },
        },
      });
      send({
        method: 'item/completed',
        params: {
          threadId: 'dream-trace-thread',
          turnId,
          item: {
            id: 'cmd-1',
            type: 'commandExecution',
            command: 'cat secret=' + secret,
            cwd,
            status: 'completed',
            aggregatedOutput: 'read token ' + secret,
            exitCode: 0,
            durationMs: 12,
          },
        },
      });
      // Request an escalated command approval so sandbox onPermission denies it and emits onReport
      const reqId = 900 + step;
      pendingApproval = {
        id: reqId,
        cb: () => {
          finishTurn(
            turnId,
            'failed',
            [{ id: 'msg-fail', type: 'agentMessage', phase: 'final_answer', text: 'Failed while handling ' + secret }],
            'CLI upstream failure with secret ' + secret,
            150,
          );
        },
      };
      send({
        id: reqId,
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId: 'dream-trace-thread',
          turnId,
          itemId: 'cmd-escalate',
          command: 'sudo rm -rf /tmp/x ' + secret,
          cwd,
          availableDecisions: ['accept', 'decline'],
        },
      });
      return;
    }

    if (mode === 'nothing_to_retain') {
      finishTurn(
        turnId,
        'completed',
        [{ id: 'msg-empty', type: 'agentMessage', phase: 'final_answer', text: JSON.stringify({ rollout_summary: '', rollout_slug: '' }) }],
        undefined,
        80,
      );
      return;
    }

    // mode === 'succeed_with_repair'
    if (text.includes('<recent-transcript>')) {
      send({
        method: 'item/started',
        params: {
          threadId: 'dream-trace-thread',
          turnId,
          item: { id: 'cmd-extract', type: 'commandExecution', command: 'echo inspect ' + secret, cwd },
        },
      });
      send({
        method: 'item/completed',
        params: {
          threadId: 'dream-trace-thread',
          turnId,
          item: {
            id: 'cmd-extract',
            type: 'commandExecution',
            command: 'echo inspect ' + secret,
            cwd,
            status: 'completed',
            aggregatedOutput: 'inspected ' + secret,
            exitCode: 0,
            durationMs: 5,
          },
        },
      });
      finishTurn(
        turnId,
        'completed',
        [{
          id: 'msg-extract',
          type: 'agentMessage',
          phase: 'final_answer',
          text: JSON.stringify({ rollout_summary: 'User prefers dark mode (' + secret + ').', rollout_slug: 'prefs' }),
        }],
        undefined,
        200,
      );
      return;
    }

    if (step === 2) {
      // Consolidate turn: write oversized MEMORY.md to trigger validation issue + repair turn
      writeFileSync(join(cwd, 'MEMORY.md'), '# Memory\\n\\n' + 'x'.repeat(8500) + '\\n', 'utf8');
      send({
        method: 'item/completed',
        params: {
          threadId: 'dream-trace-thread',
          turnId,
          item: {
            id: 'fc-1',
            type: 'fileChange',
            changes: [{ path: 'MEMORY.md' }],
            status: 'completed',
            durationMs: 9,
          },
        },
      });
      finishTurn(
        turnId,
        'completed',
        [{ id: 'msg-cons', type: 'agentMessage', phase: 'final_answer', text: 'wrote initial draft with ' + secret }],
        undefined,
        300,
      );
      return;
    }

    // Repair turn: fix MEMORY.md cleanly
    mkdirSync(join(cwd, 'knowledge'), { recursive: true });
    writeFileSync(
      join(cwd, 'MEMORY.md'),
      '# Memory\\n\\n## Preferences\\n\\n- User prefers dark mode. See [preferences](knowledge/preferences.md).\\n\\n## 主动性与介入偏好\\n\\n暂无已确认的主动性偏好。\\n',
      'utf8',
    );
    writeFileSync(join(cwd, 'knowledge', 'preferences.md'), '# Preferences\\n\\n- Prefers dark mode.\\n', 'utf8');
    send({
      method: 'item/completed',
      params: {
        threadId: 'dream-trace-thread',
        turnId,
        item: {
          id: 'fc-2',
          type: 'fileChange',
          changes: [{ path: 'MEMORY.md' }, { path: 'knowledge/preferences.md' }],
          status: 'completed',
          durationMs: 7,
        },
      },
    });
    finishTurn(
      turnId,
      'completed',
      [{ id: 'msg-repair', type: 'agentMessage', phase: 'final_answer', text: 'repaired memory cleanly' }],
      undefined,
      100,
    );
  }
});
`;
  writeFileSync(scriptPath, script, 'utf8');
  chmodSync(scriptPath, 0o755);
  return scriptPath;
}

async function seedAgentWithTranscript(root: string, agentId: string, rootSessionId: string, mainRuntime: AgentConfiguration['mainRuntime'] = 'codex') {
  const agentHome = join(root, 'agent-home');
  const workspace = join(root, 'workspace');
  mkdirSync(workspace, { recursive: true });

  const docFs = createNodeDocumentFileSystem();
  const formal = await MemoryDocuments.open(agentHome, 'personal', docFs);
  await formal.apply({
    operationId: 'seed-signals',
    path: 'knowledge/proactivity-signals.md',
    beforeHash: null,
    content: '# Signals\n\n- Keep private signal untouched\n',
  });
  await formal.syncMemoryIndex();
  await formal.close();

  const cfg: AgentConfiguration = {
    agentId,
    agentHome,
    mainRuntime,
    provider: mainRuntime ?? 'codex',
    model: 'gpt-5',
    workspace,
    mode: 'global',
    revision: 'rev-1',
    personal: { bindingId: agentId, ownerId: 'owner-1', conversationId: 'dm', epoch: 1 },
  };
  return { cfg, agentHome, workspace };
}

async function addEligibleInboxEvent(runtime: CliMainRuntime, agentId: string, rootSessionId: string, workspace: string) {
  const { ledger } = (await runtime.dreamingContext(agentId))!;
  await runtime.request('knowledge.sources.sync', {
    agentId,
    snapshot: { revision: '1', allowed: ['dm'], excluded: [] },
  });
  ledger.ensureSession({
    sessionId: rootSessionId,
    agentId,
    conversationId: `global:${agentId}`,
    mainRuntime: 'codex',
    revision: 'rev-1',
    cwd: workspace,
    ownerId: 'owner-1',
  });
  ledger.appendEvent(rootSessionId, 1, 'tool/call', {
    turn: 1,
    name: 'inbox',
    callId: 'inbox-1',
    arguments: JSON.stringify({ action: 'read', target: 'dm' }),
  });
  ledger.appendEvent(rootSessionId, 1, 'tool/result', {
    turn: 1,
    message: {
      toolCallId: 'inbox-1',
      isError: false,
      content: [{
        type: 'text',
        text: JSON.stringify({
          target: 'dm',
          delivery: 'participant',
          messages: [{
            id: 'm1',
            sender: { type: 'user', is_owner: true },
            content: 'I prefer dark mode.',
          }],
        }),
      }],
    },
  });
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('CliDreamingRunner Work recording, ledger replay, and KnowledgeUpdates contract', () => {
  it('records full redacted execution traces for failed CLI dreaming, emits knowledge.changed, and serves session.work.child replay', async () => {
    const root = makeTempDir('nano-dream-fail-trace-');
    const secret = 'sk-top-secret-dream-999999';
    const redaction = new SecretRedactionCore();
    redaction.registerValues([secret]);

    const { cfg, workspace } = await seedAgentWithTranscript(root, 'pa-fail', 'root-fail');
    const fakeCodex = makeFakeTraceCodex(root, join(root, 'state.txt'), 'fail_extract_after_tool', secret);
    const runtime = new CliMainRuntime({ agents: [cfg], redaction });
    await runtime.start();
    const notifications: Array<{ method: string; params: unknown }> = [];
    runtime.onNotification((method, params) => {
      notifications.push({ method, params });
    });

    try {
      await runtime.request('session.ensure', {
        sessionId: 'root-fail',
        agentId: cfg.agentId,
        ownerId: 'owner-1',
        cwd: workspace,
        revision: 'rev-1',
      });
      await addEligibleInboxEvent(runtime, cfg.agentId, 'root-fail', workspace);

      const runner = new CliDreamingRunner({
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        resolveRootSessionId: () => 'root-fail',
        executableOverrides: { codex: fakeCodex },
        redact: text => redaction.redactText(text),
        onDreamingProgress: (agentId, review) => runtime.notifyDreamingProgress(agentId, review),
        onMemoryUpdated: (agentId, facts, review) => runtime.notifyMemoryUpdated(agentId, facts, review),
      });

      const result = await runner.run(cfg.agentId);
      expect(result.status).toBe('failed');
      expect(result.reason).toContain('extract_failed');
      expect(result.reason).not.toContain(secret);

      // Must have emitted knowledge.changed notification so KnowledgeUpdates wakes up!
      expect(notifications.some(n => n.method === 'knowledge.changed')).toBe(true);

      // knowledge.facts must pass strict contract decoding and include the failed dreaming review with childSessionId + workMetrics
      const rawFacts = await runtime.request('knowledge.facts', {});
      const decodedFacts = decodeRuntimeResult('knowledge.facts', {}, rawFacts);
      expect(decodedFacts.facts).toEqual([]);
      expect(decodedFacts.reviews).toHaveLength(1);
      const review = decodedFacts.reviews[0]!;
      expect(review.id).toBe(result.runId);
      expect(review.agentId).toBe(cfg.agentId);
      expect(review.rootSessionId).toBe('root-fail');
      expect(review.childSessionId).toBe(`dreaming-${result.runId}`);
      expect(review.kind).toBe('dreaming');
      expect(review.stage).toBe('consolidate');
      expect(review.status).toBe('failed');
      expect(review.endedAt).toBeTypeOf('number');
      expect(review.summary).toBeTruthy();
      expect(review.summary).not.toContain(secret);
      expect(review.workMetrics).toMatchObject({
        tool_count: 1,
        model_request_state: 'requested',
        model: 'gpt-5-codex',
        usage: { total_tokens: 150 },
      });

      // session.work.children must NOT pollute ordinary subagent discovery with dreaming-*
      const children = decodeRuntimeResult('session.work.children', { sessionId: 'root-fail' },
        await runtime.request('session.work.children', { sessionId: 'root-fail' }));
      expect(children.children).toEqual([]);

      // session.work.targets for the explicit childId must return the dreaming child entry
      const targets = decodeRuntimeResult('session.work.targets', { sessionId: 'root-fail', childId: review.childSessionId! },
        await runtime.request('session.work.targets', { sessionId: 'root-fail', childId: review.childSessionId! }));
      expect(targets.children).toHaveLength(1);
      expect(targets.children[0]!.id).toBe(review.childSessionId);

      // session.work.child must return the complete redacted replay trace!
      const rawChild = await runtime.request('session.work.child', {
        sessionId: 'root-fail',
        childId: review.childSessionId!,
        afterSeq: -1,
      });
      const childPage = decodeRuntimeResult('session.work.child', {
        sessionId: 'root-fail',
        childId: review.childSessionId!,
        afterSeq: -1,
      }, rawChild);

      expect(childPage.events.some(e => e.type === 'tool/call' && e.data.name === 'commandExecution')).toBe(true);
      expect(childPage.events.some(e => e.type === 'tool/result')).toBe(true);
      expect(childPage.events.some(e => e.type === 'system/notice' && e.data.kind === 'dreaming_notice')).toBe(true);
      expect(childPage.events.some(e => e.type === 'turn/end' && (e.data.reason as { kind?: string })?.kind === 'error')).toBe(true);
      expect(childPage.events.some(e => e.type === 'user/message' && (e.data.source as { channel?: string })?.channel === 'dreaming-receipt')).toBe(true);
      expect(childPage.modelRuns.some(r => r.attempts.some(a => Boolean(a.error)))).toBe(true);
      expect(JSON.stringify(childPage)).not.toContain(secret);

      // listAgentSessions must NOT be polluted by dreaming-* child sessions
      expect(runtime.listAgentSessions(cfg.agentId).map(s => s.sessionId)).toEqual(['root-fail']);
    } finally {
      await runtime.shutdown();
    }
  });

  it('records multi-stage extract + consolidate + repair traces, persists reviews across restart, and preserves non-polluting dreamingBatch', async () => {
    const root = makeTempDir('nano-dream-ok-trace-');
    const secret = 'sk-secret-ok-123456';
    const redaction = new SecretRedactionCore();
    redaction.registerValues([secret]);

    const { cfg, workspace } = await seedAgentWithTranscript(root, 'pa-ok', 'root-ok');
    const fakeCodex = makeFakeTraceCodex(root, join(root, 'state.txt'), 'succeed_with_repair', secret);
    let runtime = new CliMainRuntime({ agents: [cfg], redaction });
    await runtime.start();
    let changedEvents = 0;
    runtime.onNotification(method => {
      if (method === 'knowledge.changed') changedEvents++;
    });

    let runId = '';
    let childSessionId = '';
    try {
      await addEligibleInboxEvent(runtime, cfg.agentId, 'root-ok', workspace);
      const runner = new CliDreamingRunner({
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        resolveRootSessionId: () => 'root-ok',
        executableOverrides: { codex: fakeCodex },
        redact: text => redaction.redactText(text),
        onDreamingProgress: (agentId, review) => runtime.notifyDreamingProgress(agentId, review),
        onMemoryUpdated: (agentId, facts, review) => runtime.notifyMemoryUpdated(agentId, facts, review),
      });

      const result = await runner.run(cfg.agentId);
      runId = result.runId;
      childSessionId = `dreaming-${runId}`;
      expect(result.status).toBe('completed');
      expect(result.repairTurnsUsed).toBe(1);
      expect(changedEvents).toBeGreaterThanOrEqual(2); // start + finish

      const factsBeforeRestart = decodeRuntimeResult('knowledge.facts', {}, await runtime.request('knowledge.facts', {}));
      expect(factsBeforeRestart.facts).toHaveLength(2);
      expect(factsBeforeRestart.reviews).toHaveLength(1);
      expect(factsBeforeRestart.reviews[0]).toMatchObject({
        id: runId,
        childSessionId,
        status: 'completed',
        kind: 'dreaming',
        stage: 'consolidate',
        workMetrics: {
          tool_count: 3, // 1 commandExecution in extract + 1 fileChange in consolidate + 1 fileChange in repair
          model_request_state: 'requested',
          model: 'gpt-5-codex',
          usage: { total_tokens: 600 },
        },
      });

      const childPage = decodeRuntimeResult('session.work.child', {
        sessionId: 'root-ok',
        childId: childSessionId,
        afterSeq: -1,
      }, await runtime.request('session.work.child', {
        sessionId: 'root-ok',
        childId: childSessionId,
        afterSeq: -1,
      }));
      expect(childPage.events.filter(e => e.type === 'tool/call')).toHaveLength(3);
      expect(childPage.events.filter(e => e.type === 'tool/result')).toHaveLength(3);
      expect(childPage.events.some(e => e.type === 'system/notice' && String(e.data.message ?? '').includes('Validation found'))).toBe(true);
      expect(childPage.events.filter(e => e.type === 'turn/end')).toHaveLength(3);
      expect(JSON.stringify(childPage)).not.toContain(secret);

      // Acknowledge facts -> facts cleared, review retained!
      for (const f of factsBeforeRestart.facts) {
        await runtime.request('knowledge.acknowledge', { id: f.id });
      }
      const afterAck = decodeRuntimeResult('knowledge.facts', {}, await runtime.request('knowledge.facts', {}));
      expect(afterAck.facts).toEqual([]);
      expect(afterAck.reviews).toHaveLength(1);

      // Second dreaming run must NOT see events from the first dreaming child session as new transcript!
      const second = await runner.run(cfg.agentId);
      expect(second.status).toBe('skipped');
      expect(second.reason).toBe('no_new_transcript');
    } finally {
      await runtime.shutdown();
    }

    // Restart CliMainRuntime on the same agentHome -> reviews and session.work.child replay survive cold restart!
    runtime = new CliMainRuntime({ agents: [cfg], redaction });
    await runtime.start();
    try {
      const afterRestart = decodeRuntimeResult('knowledge.facts', {}, await runtime.request('knowledge.facts', {}));
      expect(afterRestart.reviews).toHaveLength(1);
      expect(afterRestart.reviews[0]!.childSessionId).toBe(childSessionId);

      // Even BEFORE session.ensure on root-ok, session.work.child serves durable replay from SQLite ledger!
      const replayed = decodeRuntimeResult('session.work.child', {
        sessionId: 'root-ok',
        childId: childSessionId,
        afterSeq: -1,
      }, await runtime.request('session.work.child', {
        sessionId: 'root-ok',
        childId: childSessionId,
        afterSeq: -1,
      }));
      expect(replayed.events.filter(e => e.type === 'tool/call')).toHaveLength(3);
      expect(JSON.stringify(replayed)).not.toContain(secret);
    } finally {
      await runtime.shutdown();
    }
  });

  it('records review with model_request_state=none on custom_acp_unconfigured and completed review on nothing_to_retain', async () => {
    const root = makeTempDir('nano-dream-edge-');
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
    const root = makeTempDir('nano-dream-id-scope-');
    const { cfg, workspace } = await seedAgentWithTranscript(root, 'pa-id-scope', 'root-id-scope');
    const scriptPath = join(root, 'fake-colliding-ids-codex.mjs');
    writeFileSync(
      scriptPath,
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
      'utf8',
    );
    chmodSync(scriptPath, 0o755);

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
