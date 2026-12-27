import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { computeDreamingNightlyStatus, evaluateDreamingTiming } from '@nano/cli-runtime';
import { makeDreamingWatchdogFixture } from './dreaming-timeout-watchdog-fixture.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

describe('Unit 2: DSH cold Dreaming handoff does not fabricate current-cycle completion', () => {
  it('preserves missed overnight cycle on cold importHandoff and cold disk handoff without overwriting warm completions', async () => {
    const nowMs = Date.parse('2026-12-26T04:00:00Z');
    const lastSuccess = Date.parse('2026-12-25T03:05:00Z');
    const missedSnapshot = {
      lastCompletedCycle: '2026-12-25',
      lastConsolidatedCycle: '2026-12-25',
      lastSuccessAutomatic: lastSuccess,
      integratedTaskContextIds: ['task-missed'],
    };

    // Case A: Cold DSH target receives importHandoff directly (CLI -> DSH hot-switch).
    const f1 = await makeDreamingWatchdogFixture(cleanups, { now: () => nowMs, timeZone: 'UTC' });
    const res1 = await f1.dreaming.importHandoff('a', missedSnapshot);
    expect(res1.merged).toBe(true);
    const exported1 = await f1.dreaming.exportHandoff('a');
    expect(exported1).toMatchObject({
      lastCompletedCycle: '2026-12-25',
      lastConsolidatedCycle: '2026-12-25',
      lastSuccessAutomatic: lastSuccess,
    });
    const timing1 = evaluateDreamingTiming({
      settings: { enabled: true, nightlyHour: 3 },
      state: {
        activationAt: lastSuccess,
        lastSuccessAutomatic: lastSuccess,
        lastCompletedCycle: exported1!.lastCompletedCycle,
        lastConsolidatedCycle: exported1!.lastConsolidatedCycle,
        failures: 0,
      },
      nowMs,
      timeZone: 'UTC',
    });
    expect(timing1.dueAt).toBeLessThanOrEqual(nowMs);
    expect(computeDreamingNightlyStatus({
      enabled: true,
      active: false,
      settings: { enabled: true, nightlyHour: 3 },
      state: {
        activationAt: lastSuccess,
        lastSuccessAutomatic: lastSuccess,
        lastCompletedCycle: exported1!.lastCompletedCycle,
        lastConsolidatedCycle: exported1!.lastConsolidatedCycle,
        failures: 0,
      },
      nowMs,
      timeZone: 'UTC',
    }).completed).toBe(false);

    // Case B: Cold DSH target reads maintenance/dreaming-handoff.json from disk on first open.
    const f2 = await makeDreamingWatchdogFixture(cleanups, { now: () => nowMs, timeZone: 'UTC' });
    const maintenanceDir = join(f2.workspace, 'maintenance');
    mkdirSync(maintenanceDir, { recursive: true });
    writeFileSync(join(maintenanceDir, 'dreaming-handoff.json'), JSON.stringify(missedSnapshot), 'utf8');
    await f2.dreaming.status('a');
    const exported2 = await f2.dreaming.exportHandoff('a');
    expect(exported2).toMatchObject({
      lastCompletedCycle: '2026-12-25',
      lastConsolidatedCycle: '2026-12-25',
      lastSuccessAutomatic: lastSuccess,
    });

    // Case C: Warm DSH target that already completed 2026-12-26 preserves 2026-12-26 on stale import.
    const f3 = await makeDreamingWatchdogFixture(cleanups, { now: () => nowMs, timeZone: 'UTC' });
    await f3.dreaming.importHandoff('a', {
      lastCompletedCycle: '2026-12-26',
      lastConsolidatedCycle: '2026-12-26',
      lastSuccessAutomatic: Date.parse('2026-12-26T03:05:00Z'),
    });
    await f3.dreaming.importHandoff('a', missedSnapshot);
    const exported3 = await f3.dreaming.exportHandoff('a');
    expect(exported3?.lastCompletedCycle).toBe('2026-12-26');
    expect(exported3?.lastConsolidatedCycle).toBe('2026-12-26');

    // Case D: Concurrent cold importHandoff calls never drop the second snapshot due to TOCTOU.
    const f4 = await makeDreamingWatchdogFixture(cleanups, { now: () => nowMs, timeZone: 'UTC' });
    await Promise.all([
      f4.dreaming.importHandoff('a', missedSnapshot),
      f4.dreaming.importHandoff('a', {
        lastCompletedCycle: '2026-12-25',
        lastConsolidatedCycle: '2026-12-25',
        integratedTaskContextIds: ['task-concurrent'],
      }),
    ]);
    const exported4 = await f4.dreaming.exportHandoff('a');
    expect(exported4?.lastCompletedCycle).toBe('2026-12-25');
    expect(exported4?.integratedTaskContextIds).toEqual(
      expect.arrayContaining(['task-missed', 'task-concurrent']),
    );
  });
});
