import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import {
  createBoundaryTracker,
  qualifiedEvents,
  safeBoundary,
} from '../src/knowledge/memory-source-view.js';
import { mergeDreamingScheduleHandoff } from '@nano/cli-runtime';
import { makeDreamingWatchdogFixture, makeFakeAgentHandle } from './dreaming-timeout-watchdog-fixture.js';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function makeEvent(seq: number, time: number, type: string, data: Record<string, unknown>): SessionEvent {
  return { seq, time, type, data } as unknown as SessionEvent;
}

describe('DSH source boundary resilience (feat-1176 P0)', () => {
  it('crosses official TOOL_NOT_STARTED interrupted parallel tool results without freezing subsequent turns', () => {
    // Reproduces production PA 2026-12-05 turn 2424: 6 parallel tool-calls declared in assistant/message,
    // only #1 emitted tool/call before interruption, and DSH synthesized 6 interrupted tool/result events.
    const events: SessionEvent[] = [
      makeEvent(1, 1000, 'turn/start', { turn: 1 }),
      makeEvent(2, 1010, 'user/message', {
        id: 'u-1',
        source: { kind: 'user', actorId: 'owner', conversationId: 'c1', messageId: 'm1' },
        content: [{ type: 'text', text: 'Check six things' }],
      }),
      makeEvent(3, 1020, 'assistant/message', {
        message: {
          id: 'a-1',
          role: 'assistant',
          content: [
            { type: 'tool-call', id: 'call-1', name: 'inbox', arguments: '{}' },
            { type: 'tool-call', id: 'call-2', name: 'read_messages', arguments: '{}' },
            { type: 'tool-call', id: 'call-3', name: 'task_graph', arguments: '{}' },
          ],
        },
      }),
      makeEvent(4, 1030, 'tool/call', { callId: 'call-1', name: 'inbox', arguments: '{}' }),
      makeEvent(5, 1040, 'tool/result', {
        message: { id: 'interrupted-tool-result-call-1-5', toolCallId: 'call-1', isError: true, content: [{ type: 'text', text: 'Interrupted' }] },
      }),
      makeEvent(6, 1041, 'tool/result', {
        message: { id: 'interrupted-tool-result-call-2-6', toolCallId: 'call-2', isError: true, content: [{ type: 'text', text: 'TOOL_NOT_STARTED' }] },
      }),
      makeEvent(7, 1042, 'tool/result', {
        message: { id: 'interrupted-tool-result-call-3-7', toolCallId: 'call-3', isError: true, content: [{ type: 'text', text: 'TOOL_NOT_STARTED' }] },
      }),
      makeEvent(8, 1050, 'step/end', {}),
      makeEvent(9, 1060, 'turn/end', { reason: { kind: 'interrupted' } }),
      // Subsequent normal conversation days later
      makeEvent(10, 2000, 'turn/start', { turn: 2 }),
      makeEvent(11, 2010, 'user/message', {
        id: 'u-2',
        source: { kind: 'user', actorId: 'owner', conversationId: 'c1', messageId: 'm2' },
        content: [{ type: 'text', text: 'Remember my new Tokyo schedule' }],
      }),
      makeEvent(12, 2020, 'assistant/message', {
        message: { id: 'a-2', role: 'assistant', content: [{ type: 'text', text: 'Noted.' }] },
      }),
      makeEvent(13, 2030, 'step/end', {}),
      makeEvent(14, 2040, 'turn/end', { reason: { kind: 'completed' } }),
    ];

    const boundary = safeBoundary(events);
    expect(boundary.blocked).toBeUndefined();
    expect(boundary.through).toBe(13);
    expect(boundary.time).toBe(2030);
    expect(boundary.anomalies.filter(a => a.kind === 'tool_not_started_result')).toHaveLength(2);

    const qualified = qualifiedEvents(events);
    expect(qualified.some(e => e.type === 'tool/result' && e.data.message.toolCallId === 'call-2')).toBe(true);
    expect(qualified.some(e => e.type === 'user/message' && e.data.id === 'u-2')).toBe(true);
  });

  it('recovers past a closed historical turn with an unclosed tool/call while still waiting on an open tail turn', () => {
    const events: SessionEvent[] = [
      makeEvent(1, 1000, 'turn/start', { turn: 1 }),
      makeEvent(2, 1010, 'tool/call', { callId: 'leaked-call', name: 'bash', arguments: '{}' }),
      makeEvent(3, 1020, 'turn/end', { reason: { kind: 'error' } }),
      // Completed turn 2 after the closed broken turn
      makeEvent(4, 2000, 'turn/start', { turn: 2 }),
      makeEvent(5, 2010, 'assistant/message', {
        message: { id: 'a-2', role: 'assistant', content: [{ type: 'text', text: 'Recovered.' }] },
      }),
      makeEvent(6, 2020, 'step/end', {}),
      makeEvent(7, 2030, 'turn/end', { reason: { kind: 'completed' } }),
      // In-flight open tail turn 3 (no turn/end yet, pending tool/call)
      makeEvent(8, 3000, 'turn/start', { turn: 3 }),
      makeEvent(9, 3010, 'tool/call', { callId: 'live-call', name: 'read', arguments: '{}' }),
      makeEvent(10, 3020, 'step/end', {}),
    ];

    const boundary = safeBoundary(events);
    expect(boundary.blocked).toBeUndefined();
    expect(boundary.through).toBe(6);
    expect(boundary.anomalies).toEqual([
      expect.objectContaining({ kind: 'closed_turn_unclosed_call', toolCallId: 'leaked-call' }),
    ]);
  });

  it('fails loud with explicit blocked metadata on genuinely orphaned tool/result (never declared or started)', () => {
    const events: SessionEvent[] = [
      makeEvent(1, 1000, 'turn/start', { turn: 1 }),
      makeEvent(2, 1010, 'step/end', {}),
      makeEvent(3, 1020, 'turn/end', { reason: { kind: 'completed' } }),
      makeEvent(4, 2000, 'turn/start', { turn: 2 }),
      makeEvent(5, 2010, 'tool/result', {
        message: { id: 'corrupt-1', toolCallId: 'never-existed', isError: false, content: [{ type: 'text', text: 'orphan' }] },
      }),
      makeEvent(6, 2020, 'step/end', {}),
    ];

    const boundary = safeBoundary(events);
    expect(boundary.through).toBe(2);
    expect(boundary.blocked).toMatchObject({
      seq: 5,
      reason: expect.stringContaining('never-existed'),
    });
    expect(boundary.anomalies).toContainEqual(
      expect.objectContaining({ kind: 'unpaired_result', toolCallId: 'never-existed', seq: 5 }),
    );
  });

  it('keeps createBoundaryTracker state consistent across mid-turn priming', () => {
    const tracker = createBoundaryTracker();
    tracker.observe(makeEvent(1, 1000, 'turn/start', { turn: 1 }));
    tracker.observe(makeEvent(2, 1010, 'assistant/message', {
      message: {
        id: 'a-1',
        role: 'assistant',
        content: [{ type: 'tool-call', id: 'c-not-started', name: 'read_messages', arguments: '{}' }],
      },
    }));
    const outcome = tracker.observe(makeEvent(3, 1020, 'tool/result', {
      message: { id: 'int-1', toolCallId: 'c-not-started', isError: true, content: [{ type: 'text', text: 'TOOL_NOT_STARTED' }] },
    }));
    expect(outcome).toEqual({ kind: 'tool_not_started_result', callId: 'c-not-started', toolName: 'read_messages' });
    expect(tracker.pendingCount()).toBe(0);
  });

  it('merges DSH <-> CLI round-trip handoff without resetting protocol-2 stream progress', () => {
    const merged = mergeDreamingScheduleHandoff(
      {
        protocol: 2 as const,
        activationAt: 1000,
        lastCompletedCycle: '2026-12-20',
        lastConsolidatedCycle: '2026-12-19',
        failures: 2,
        retryAt: 9999,
        integratedTaskContextIds: ['m-old'],
        streams: { 'sess-1': { baseline: 10, cursor: 50 } },
      },
      {
        lastCompletedCycle: '2026-12-22',
        lastConsolidatedCycle: '2026-12-21',
        lastSuccessAutomatic: 5000,
        integratedTaskContextIds: ['m-old', 'm-new'],
      },
    );
    expect(merged.protocol).toBe(2);
    expect(merged.streams).toEqual({ 'sess-1': { baseline: 10, cursor: 50 } });
    expect(merged.lastCompletedCycle).toBe('2026-12-22');
    expect(merged.lastConsolidatedCycle).toBe('2026-12-21');
    expect(merged.failures).toBe(0);
    expect(merged.retryAt).toBeUndefined();
    expect(merged.integratedTaskContextIds).toEqual(['m-old', 'm-new']);
  });

  it('publishes a failed pre-launch Work record and reports backlog.state=blocked on genuinely orphaned tool/result', async () => {
    const f = await makeDreamingWatchdogFixture(cleanups);
    f.owners.set(Buffer.from('a').toString('base64url'), {
      protocol: 2,
      activationAt: 0,
      streams: { 'root-a': { baseline: -1, cursor: -1 } },
      integrated: {},
      rotation: 0,
      failures: 0,
    });

    // Append a completed turn containing a genuinely orphaned tool/result + step/end!
    f.rootSession.append('turn/start', { turn: 1 } as never);
    f.rootSession.append(
      'tool/result',
      {
        message: {
          id: 'orphan-res-1',
          toolCallId: 'never-declared-call',
          isError: false,
          content: [{ type: 'text', text: 'corrupt orphan result' }],
        },
      } as never,
      { surfaceOp: 'append' },
    );
    f.rootSession.append('step/end', {} as never);
    f.rootSession.append('turn/end', { reason: { kind: 'completed' } } as never);

    // Status MUST report backlog.state = 'blocked' (never silent green 'no_eligible_increment').
    const st = (await f.dreaming.status('a')) as { backlog: { state: string; blocked: Array<{ reason: string }> } };
    expect(st.backlog.state).toBe('blocked');
    expect(st.backlog.blocked.some(b => b.reason.includes('never-declared-call'))).toBe(true);

    // Manual or automatic start MUST publish a pre-launch failure Work record with zero model execution!
    const res = (await f.dreaming.start(f.parent, false)) as {
      accepted: boolean;
      runId?: string;
      state?: string;
      reason?: string;
      summary?: string;
    };
    expect(res).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('never-declared-call'),
    });
    const reviews = await f.dreaming.reviews();
    expect(reviews.length).toBeGreaterThan(0);
    const failedReview = reviews.find(r => r.status === 'failed');
    expect(failedReview).toMatchObject({
      status: 'failed',
      kind: 'dreaming',
      workMetrics: { tool_count: 0, model_request_state: 'none' },
    });
    expect(failedReview?.summary).toContain('never-declared-call');

    const failedRunId = failedReview!.id;
    const savedRun = f.runs.get(failedRunId) as Record<string, unknown>;
    expect(savedRun).toMatchObject({
      state: 'failed',
      childSessionId: `dreaming-${failedRunId}`,
      identityRecorded: false,
    });

    // Work notification MUST have fired!
    expect(f.notifications.length).toBeGreaterThan(0);

    // Descendants maintenanceChild lookup MUST mark prelaunchFailed so eventPage() returns empty durable page!
    const childInfo = await f.dreaming.maintenanceChild('root-a', `dreaming-${failedRunId}`);
    expect(childInfo).toMatchObject({
      id: `dreaming-${failedRunId}`,
      parentId: 'root-a',
      prelaunchFailed: true,
    });
  });

  it('exports, imports, and consumes cold dreaming-handoff.json while preserving protocol-2 streams', async () => {
    const f = await makeDreamingWatchdogFixture(cleanups);
    const key = Buffer.from('a').toString('base64url');
    f.owners.set(key, {
      protocol: 2,
      activationAt: 1000,
      lastCompletedCycle: '2026-12-20',
      lastConsolidatedCycle: '2026-12-20',
      streams: { 'root-a': { baseline: 5, cursor: 42 } },
      integrated: {},
      integratedTaskContextIds: ['tc-1'],
      rotation: 0,
      failures: 0,
    });

    const exported = await f.dreaming.exportHandoff('a');
    expect(exported).toMatchObject({
      lastCompletedCycle: '2026-12-20',
      lastConsolidatedCycle: '2026-12-20',
      integratedTaskContextIds: ['tc-1'],
    });

    // Import newer cycle from CLI -> preserves DSH protocol-2 stream cursor (42) while advancing cycle!
    await f.dreaming.importHandoff('a', {
      lastCompletedCycle: '2026-12-23',
      lastConsolidatedCycle: '2026-12-22',
      lastSuccessAutomatic: 99_000,
      integratedTaskContextIds: ['tc-1', 'tc-2'],
    });
    const afterImport = f.owners.get(key);
    expect(afterImport.streams).toEqual({ 'root-a': { baseline: 5, cursor: 42 } });
    expect(afterImport.lastCompletedCycle).toBe('2026-12-23');
    expect(afterImport.integratedTaskContextIds).toEqual(['tc-1', 'tc-2']);

    // Cold handoff file maintenance/dreaming-handoff.json is consumed on fresh DSH owner initialization!
    const cold = await makeDreamingWatchdogFixture(cleanups);
    cold.owners.set(key, {
      protocol: 2,
      activationAt: 1000,
      lastCompletedCycle: '2026-12-23',
      lastConsolidatedCycle: '2026-12-22',
      streams: { 'root-a': { baseline: 5, cursor: 42 } },
      integrated: {},
      integratedTaskContextIds: ['tc-1', 'tc-2'],
      rotation: 0,
      failures: 0,
    });
    mkdirSync(join(cold.workspace, 'maintenance'), { recursive: true });
    writeFileSync(
      join(cold.workspace, 'maintenance', 'dreaming-handoff.json'),
      JSON.stringify({
        lastCompletedCycle: '2026-12-25',
        lastConsolidatedCycle: '2026-12-25',
        integratedTaskContextIds: ['tc-3'],
      }),
      'utf8',
    );
    await cold.dreaming.nightlyStatus('a');
    const afterCold = await cold.dreaming.exportHandoff('a');
    expect(afterCold?.lastCompletedCycle).toBe('2026-12-25');
    expect(afterCold?.integratedTaskContextIds).toEqual(expect.arrayContaining(['tc-1', 'tc-2', 'tc-3']));
    expect(cold.owners.get(key).streams).toEqual({ 'root-a': { baseline: 5, cursor: 42 } });
  });

  it('executes end-to-end Dreaming.start() across TOOL_NOT_STARTED parallel interrupts and closed-turn unclosed calls to update MEMORY.md', async () => {
    let consolidationSawLaterPreference = false;
    const f = await makeDreamingWatchdogFixture(cleanups, {
      agentCreate: async sessionId => {
        const fake = makeFakeAgentHandle({ sessionId, cwd: f.workspace, completeImmediately: false });
        const origFollowup = fake.handle.agent.followup;
        fake.handle.agent.followup = (msg: any) => {
          const text = JSON.stringify(msg ?? '');
          if (text.includes('Friday afternoon architecture review')) {
            consolidationSawLaterPreference = true;
          }
          const memPath = join(f.library.root, 'MEMORY.md');
          writeFileSync(
            memPath,
            '# Expert memory\n\n## 领域背景与稳定规范\n\n- Friday afternoon architecture review reserved.\n',
            'utf8',
          );
          execFileSync('git', ['-C', f.library.root, 'add', '--', 'MEMORY.md']);
          execFileSync('git', [
            '-C',
            f.library.root,
            '-c',
            'user.name=Nano',
            '-c',
            'user.email=memory@localhost',
            'commit',
            '-m',
            'Consolidate after interrupted parallel calls',
          ]);
          fake.session.append('turn/start', { turn: 1 } as never);
          fake.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } } as never);
          fake.handle.agent.cancel({ kind: 'stop', reason: 'done' });
          return origFollowup();
        };
        return fake.handle;
      },
    });
    const key = Buffer.from('a').toString('base64url');
    f.owners.set(key, {
      protocol: 2,
      activationAt: 0,
      streams: { 'root-a': { baseline: -1, cursor: -1 } },
      integrated: {},
      rotation: 0,
      failures: 0,
    });

    // Turn 1: interrupted parallel calls with TOOL_NOT_STARTED (reproducing production PA turn 2424)
    f.rootSession.append('turn/start', { turn: 1 } as never);
    f.rootSession.append('user/message', createUserMessage({
      source: { kind: 'user', actorId: 'owner', channel: 'web', conversationId: 'c1', messageId: 'm-int-1' } as never,
      content: [{ type: 'text', text: 'Check two tools' }],
    }), { surfaceOp: 'append' });
    f.rootSession.append('assistant/message', {
      message: {
        id: 'a-int-1',
        role: 'assistant',
        source: { kind: 'assistant' },
        content: [
          { type: 'tool-call', id: 'p-1', name: 'inbox', arguments: '{}' },
          { type: 'tool-call', id: 'p-2', name: 'read_messages', arguments: '{}' },
        ],
      },
    } as never, { surfaceOp: 'append' });
    f.rootSession.append('tool/call', { callId: 'p-1', name: 'inbox', arguments: '{}' } as never);
    f.rootSession.append('tool/result', {
      message: { id: 'r-1', role: 'tool', source: { kind: 'tool' }, toolCallId: 'p-1', isError: true, content: [{ type: 'text', text: 'Interrupted' }] },
    } as never, { surfaceOp: 'append' });
    f.rootSession.append('tool/result', {
      message: { id: 'r-2', role: 'tool', source: { kind: 'tool' }, toolCallId: 'p-2', isError: true, content: [{ type: 'text', text: 'TOOL_NOT_STARTED' }] },
    } as never, { surfaceOp: 'append' });
    f.rootSession.append('step/end', {} as never);
    f.rootSession.append('turn/end', { reason: { kind: 'interrupted' } } as never);

    // Turn 2: closed turn with unclosed tool/call
    f.rootSession.append('turn/start', { turn: 2 } as never);
    f.rootSession.append('tool/call', { callId: 'leaked-2', name: 'bash', arguments: '{}' } as never);
    f.rootSession.append('turn/end', { reason: { kind: 'error' } } as never);

    // Turn 3: normal completed turn after both anomalies
    f.rootSession.append('turn/start', { turn: 3 } as never);
    f.rootSession.append('user/message', createUserMessage({
      source: { kind: 'user', actorId: 'owner', channel: 'web', conversationId: 'c1', messageId: 'm-ok-3' } as never,
      content: [{ type: 'text', text: 'Remember: Friday afternoon architecture review is reserved.' }],
    }), { surfaceOp: 'append' });
    f.rootSession.append('assistant/message', {
      message: { id: 'a-ok-3', role: 'assistant', source: { kind: 'assistant' }, content: [{ type: 'text', text: 'Noted.' }] },
    } as never, { surfaceOp: 'append' });
    f.rootSession.append('step/end', {} as never);
    f.rootSession.append('turn/end', { reason: { kind: 'completed' } } as never);

    const statusBefore = (await f.dreaming.status('a')) as { backlog: { state: string; blocked: unknown[] } };
    expect(statusBefore.backlog.blocked).toEqual([]);
    expect(statusBefore.backlog.state).toBe('pending');

    const res = (await f.dreaming.start(f.parent, false)) as { accepted: boolean; state: string };
    expect(res).toMatchObject({ accepted: true, state: 'completed' });
    expect(consolidationSawLaterPreference).toBe(true);
    expect(readFileSync(join(f.library.root, 'MEMORY.md'), 'utf8')).toContain('Friday afternoon architecture review');
    expect(f.owners.get(key).streams['root-a'].cursor).toBeGreaterThan(10);
    const reviews = await f.dreaming.reviews();
    expect(reviews.some(r => r.status === 'completed')).toBe(true);
  });
});
