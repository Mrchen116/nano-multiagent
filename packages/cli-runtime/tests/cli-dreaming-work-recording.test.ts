import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeRuntimeResult } from '@nano/product-contracts/runtime-rpc';
import {
  CliDreamingRunner,
  CliMainRuntime,
  SecretRedactionCore,
} from '../src/index.js';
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

describe('CliDreamingRunner Work recording, ledger replay, and KnowledgeUpdates contract', () => {
  it('records full redacted execution traces for failed CLI dreaming, emits knowledge.changed, and serves session.work.child replay', async () => {
    const root = temps.makeTempDir('nano-dream-fail-trace-');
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
    const root = temps.makeTempDir('nano-dream-ok-trace-');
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
});
