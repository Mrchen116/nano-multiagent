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
import { mergeDreamingScheduleHandoff, resolveInitialDreamingCycles } from '@nano/cli-runtime';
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

describe('DSH Dreaming pre-launch Work failure and handoff continuity (feat-1176)', () => {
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

  it('preserves earlier incoming cycles on first-time CLI -> DSH importHandoff and cold handoff when now is later', async () => {
    const laterNow = Date.parse('2027-01-05T09:00:00Z');

    // Case 1: Fresh DSH owner (no prior owners record) receiving live CLI -> DSH importHandoff
    const live = await makeDreamingWatchdogFixture(cleanups, { nowMs: () => laterNow });
    await live.dreaming.importHandoff('a', {
      lastCompletedCycle: '2026-12-27',
      lastConsolidatedCycle: '2026-12-26',
      lastSuccessAutomatic: Date.parse('2026-12-26T19:05:00Z'),
      integratedTaskContextIds: ['tc-live-1'],
    });
    const afterLive = await live.dreaming.exportHandoff('a');
    expect(afterLive).toMatchObject({
      lastCompletedCycle: '2026-12-27',
      lastConsolidatedCycle: '2026-12-26',
      integratedTaskContextIds: ['tc-live-1'],
    });

    // Subsequent stale import MUST NOT regress the now-persisted DSH owner
    await live.dreaming.importHandoff('a', {
      lastCompletedCycle: '2026-12-24',
      lastConsolidatedCycle: '2026-12-23',
      integratedTaskContextIds: ['tc-live-stale'],
    });
    const afterStale = await live.dreaming.exportHandoff('a');
    expect(afterStale).toMatchObject({
      lastCompletedCycle: '2026-12-27',
      lastConsolidatedCycle: '2026-12-26',
      integratedTaskContextIds: ['tc-live-1', 'tc-live-stale'],
    });

    // Case 2: Fresh DSH owner consuming cold maintenance/dreaming-handoff.json on later clock
    const cold = await makeDreamingWatchdogFixture(cleanups, { nowMs: () => laterNow });
    mkdirSync(join(cold.workspace, 'maintenance'), { recursive: true });
    writeFileSync(
      join(cold.workspace, 'maintenance', 'dreaming-handoff.json'),
      JSON.stringify({
        lastCompletedCycle: '2026-12-27',
        lastConsolidatedCycle: '2026-12-26',
        integratedTaskContextIds: ['tc-cold-1'],
      }),
      'utf8',
    );
    await cold.dreaming.nightlyStatus('a');
    const afterCold = await cold.dreaming.exportHandoff('a');
    expect(afterCold).toMatchObject({
      lastCompletedCycle: '2026-12-27',
      lastConsolidatedCycle: '2026-12-26',
      integratedTaskContextIds: ['tc-cold-1'],
    });

    // Case 3: Empty `{}` cold dreaming-handoff.json alongside live CLI -> DSH importHandoff
    // MUST NOT seed wall-clock "today" and clobber live importHandoff's earlier cycles.
    const both = await makeDreamingWatchdogFixture(cleanups, { nowMs: () => laterNow });
    mkdirSync(join(both.workspace, 'maintenance'), { recursive: true });
    writeFileSync(join(both.workspace, 'maintenance', 'dreaming-handoff.json'), '{}', 'utf8');
    await both.dreaming.importHandoff('a', {
      lastCompletedCycle: '2026-12-27',
      lastConsolidatedCycle: '2026-12-26',
      integratedTaskContextIds: ['tc-both-1'],
    });
    const afterBoth = await both.dreaming.exportHandoff('a');
    expect(afterBoth).toMatchObject({
      lastCompletedCycle: '2026-12-27',
      lastConsolidatedCycle: '2026-12-26',
      integratedTaskContextIds: ['tc-both-1'],
    });

    // Case 4: Empty-string cycles in handoff fall back cleanly instead of persisting ""
    const emptyCycles = resolveInitialDreamingCycles({
      nowMs: laterNow,
      timeZone: 'UTC',
      anchorHour: 3,
      handoff: { lastCompletedCycle: '', lastConsolidatedCycle: '  ' },
    });
    expect(emptyCycles).toEqual({
      lastCompletedCycle: '2027-01-05',
      lastConsolidatedCycle: '2027-01-05',
    });
  });

});
