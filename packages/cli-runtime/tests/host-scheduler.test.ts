import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HostScheduler,
  localPartsToUtcMs,
  nextOccurrenceForRecord,
  type HostScheduleRecord,
  type HostSchedulerOptions,
  type ScheduleTriggerPayload,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Zero-DSH recurrence & DST semantics across all 7 schedule kinds', () => {
  it('handles spring-forward nonexistent local time skip and fall-back earlier-instant preference', () => {
    // America/New_York spring forward: 2026-03-08 02:30 local time does NOT exist.
    const springMissing = localPartsToUtcMs(
      { year: 2026, month: 3, day: 8, hour: 2, minute: 30, second: 0 },
      'America/New_York',
    );
    expect(springMissing).toBeUndefined();

    // Daily 02:30 in America/New_York starting just before spring forward skips Mar 8 and lands on Mar 9 EDT (-04:00).
    const dailyRec: HostScheduleRecord = {
      id: 's-dst',
      kind: 'daily',
      title: 'DST daily',
      prompt: 'Check',
      time: '02:30',
      timeZone: 'America/New_York',
      scheduledAt: '2026-03-08T07:30:00.000Z',
    };
    const nextAfterMar7 = nextOccurrenceForRecord(dailyRec, Date.parse('2026-03-08T06:00:00.000Z'));
    expect(nextAfterMar7).toBe('2026-03-09T06:30:00.000Z');

    // America/New_York fall back: 2026-11-01 01:30 occurs twice (EDT -04:00 = 05:30Z and EST -05:00 = 06:30Z).
    // Earlier instant (05:30Z) must be chosen.
    const fallBack = localPartsToUtcMs(
      { year: 2026, month: 11, day: 1, hour: 1, minute: 30, second: 0 },
      'America/New_York',
    );
    expect(fallBack).toBe(Date.parse('2026-11-01T05:30:00.000Z'));
  });

  it('computes next occurrences for after, at, every, weekly, cron, and rrule records', () => {
    const baseMs = Date.parse('2026-06-01T00:00:00.000Z');
    expect(nextOccurrenceForRecord({ id: '1', kind: 'after', title: 't', prompt: 'p', afterSeconds: 60, scheduledAt: '2026-06-01T00:01:00.000Z' }, baseMs))
      .toBe('2026-06-01T00:01:00.000Z');
    expect(nextOccurrenceForRecord({ id: '2', kind: 'at', title: 't', prompt: 'p', scheduledAt: '2026-06-01T00:00:00.000Z' }, baseMs))
      .toBeUndefined();
    expect(nextOccurrenceForRecord({ id: '3', kind: 'every', title: 't', prompt: 'p', everySeconds: 300, scheduledAt: '2026-06-01T00:00:00.000Z' }, baseMs + 610_000))
      .toBe('2026-06-01T00:15:00.000Z');
    expect(nextOccurrenceForRecord({ id: '4', kind: 'weekly', title: 't', prompt: 'p', time: '09:00', timeZone: 'UTC', weekdays: [3], scheduledAt: '2026-06-03T09:00:00.000Z' }, baseMs))
      .toBe('2026-06-03T09:00:00.000Z');
    expect(nextOccurrenceForRecord({ id: '5', kind: 'cron', title: 't', prompt: 'p', expression: '30 8 * * 1-5', timeZone: 'UTC', scheduledAt: '2026-06-01T08:30:00.000Z' }, baseMs))
      .toBe('2026-06-01T08:30:00.000Z');
    expect(nextOccurrenceForRecord({
      id: '6',
      kind: 'rrule',
      title: 'Month-end weekday',
      prompt: 'p',
      rrule: 'DTSTART;TZID=Asia/Singapore:20260901T080000\nRRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
      scheduledAt: '2026-09-30T00:00:00.000Z',
    }, Date.parse('2026-09-01T00:00:00.000Z'))).toBe('2026-09-30T00:00:00.000Z');
  });
});

describe('HostScheduler CRUD, logical clock, coalescing, health pause, and legacy DSH import', () => {
  it('runs full CRUD, coalesces missed occurrences on logical clock advance, and respects health pause', async () => {
    const agentHome = makeTempDir('nano-sched-home-');
    let nowMs = Date.parse('2026-07-01T08:00:00.000Z');
    let paused = false;
    const delivered: ScheduleTriggerPayload[] = [];

    const scheduler = new HostScheduler({
      resolveAgentHome: () => agentHome,
      listAgentIds: () => ['agent-1'],
      isAgentPaused: () => paused,
      deliver: async payload => {
        delivered.push(payload);
        return { accepted: true, targetSessionId: payload.sessionId };
      },
    });
    scheduler.useClock(() => nowMs);

    try {
      const created = await scheduler.create('agent-1', 'sess-1', {
        title: 'Hourly check',
        prompt: 'Inspect status',
        rrule: 'DTSTART:20260701T090000Z\nRRULE:FREQ=HOURLY',
      });
      expect(created.status).toBe('active');
      expect(created.scheduledAt).toBe('2026-07-01T09:00:00.000Z');

      // Optimistic concurrency conflict check
      const conflict = await scheduler.edit('agent-1', 'sess-1', {
        id: created.id,
        action: 'update',
        title: 'Renamed',
        expectedUpdatedAt: '1999-01-01T00:00:00.000Z',
      });
      expect(conflict).toMatchObject({ code: 'schedule_conflict' });

      // Valid waitInspect
      expect(scheduler.waitInspect('agent-1', 'sess-1', created.id)).toMatchObject({ valid: true });

      // While paused (e.g. cli_auth_required), advanceTo delivers 0
      paused = true;
      nowMs = Date.parse('2026-07-01T11:30:00.000Z');
      expect(await scheduler.advanceTo(nowMs)).toBe(0);
      expect(delivered).toHaveLength(0);

      // Once recovered, downtime 09:00 / 10:00 / 11:00 coalesces into ONLY latest missed (11:00Z)!
      paused = false;
      expect(await scheduler.advanceTo(nowMs)).toBe(1);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]?.scheduledAt).toBe('2026-07-01T11:00:00.000Z');

      // Next occurrence advanced cleanly to 12:00Z, and history recorded the delivery
      const viewed = await scheduler.view('agent-1', 'sess-1', created.id);
      expect('scheduledAt' in viewed && viewed.scheduledAt).toBe('2026-07-01T12:00:00.000Z');
      const hist = scheduler.history('agent-1', 'sess-1', created.id);
      expect('records' in hist && hist.records).toHaveLength(1);

      // Session rebind after DSH <-> CLI hot switch
      scheduler.rebindAgentSessions('agent-1', 'sess-rotated-2');
      nowMs = Date.parse('2026-07-01T12:05:00.000Z');
      expect(await scheduler.advanceTo(nowMs)).toBe(1);
      expect(delivered[1]?.sessionId).toBe('sess-rotated-2');
    } finally {
      scheduler.stop();
    }
  });

  it('idempotently imports legacy DSH schedules from both ordinary and PA partition homes without modifying originals', async () => {
    const agentHome = makeTempDir('nano-sched-mig-home-');
    const legacyDshHome = makeTempDir('nano-sched-mig-dsh-');
    const agentId = 'pa-migrated';
    const digest = createHash('sha256').update(agentId).digest('hex');

    const paSchedDir = join(legacyDshHome, 'pa', 'cGFfMQ', 'schedules', digest, 'tasks');
    mkdirSync(paSchedDir, { recursive: true });
    const legacyFile = join(paSchedDir, 'task-1.json');
    const legacyJson = JSON.stringify({
      target: { kind: 'session', sessionId: 'old-dsh-sess' },
      status: 'active',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      record: {
        id: 'schedule-legacy-1',
        kind: 'daily',
        title: 'Morning brief',
        prompt: 'Send daily digest',
        time: '09:00',
        timeZone: 'Asia/Shanghai',
        scheduledAt: '2026-08-01T01:00:00.000Z',
      },
      deliveryHistory: { records: [], earlierRecordsUnavailable: false, earlierRecordsPruned: false },
    });
    writeFileSync(legacyFile, legacyJson, 'utf8');

    const scheduler = new HostScheduler({
      resolveAgentHome: () => agentHome,
      listAgentIds: () => [agentId],
      legacyDshHomes: () => [legacyDshHome],
      deliver: async () => ({ accepted: true }),
    });
    try {
      const jobs = scheduler.jobs(agentId);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({ id: 'schedule-legacy-1', name: 'Morning brief', status: 'active' });
      // Second import call is an idempotent no-op
      expect(scheduler.importLegacyDshSchedules(agentId)).toBe(0);
      // Original DSH schedule file is completely untouched
      expect(existsSync(legacyFile)).toBe(true);
      expect(readFileSync(legacyFile, 'utf8')).toBe(legacyJson);
    } finally {
      scheduler.stop();
    }
  });
});

describe('HostScheduler delivery races', () => {
  const hourly = { title: 'Check', prompt: 'Original', rrule: 'DTSTART:20260701T090000Z\nRRULE:FREQ=HOURLY' };
  const due = Date.parse('2026-07-01T09:00:00.000Z');
  const hour = 3_600_000;
  let scheduler: HostScheduler;

  function setup(deliver: HostSchedulerOptions['deliver']) {
    const home = makeTempDir('nano-sched-race-');
    scheduler = new HostScheduler({ resolveAgentHome: () => home, listAgentIds: () => ['agent'], deliver });
    scheduler.useClock(() => due - hour);
  }

  afterEach(() => scheduler.stop());

  it('leaves no receipt on refusal and retries a timed occurrence with its original ID', async () => {
    const attempts: ScheduleTriggerPayload[] = [];
    let accepted = false;
    setup(async payload => {
      attempts.push(payload);
      return { accepted };
    });
    const task = await scheduler.create('agent', 'chat', { ...hourly, rrule: hourly.rrule + ';COUNT=1' });
    expect(await scheduler.triggerNow('agent', 'chat', task.id)).toMatchObject({ triggered: false });
    expect(await scheduler.tickDue(due)).toBe(0);
    expect(await scheduler.view('agent', 'chat', task.id)).toEqual(task);
    expect(scheduler.evidence('agent', 'chat')).toEqual([]);
    accepted = true;
    expect(await scheduler.tickDue(due + 1000)).toBe(1);
    expect(attempts[2].messageId).toBe(attempts[1].messageId);
    expect(await scheduler.view('agent', 'chat', task.id)).toMatchObject({ status: 'ended' });
  });

  it.each(['busy', 'unknown'])('pins a %s occurrence through restart and a later recurrence', async reason => {
    const home = makeTempDir('nano-sched-retry-');
    const attempts: ScheduleTriggerPayload[] = [];
    function open() {
      scheduler = new HostScheduler({
        resolveAgentHome: () => home, listAgentIds: () => ['agent'],
        deliver: async payload => {
          attempts.push(payload);
          if (attempts.length === 1 && reason === 'unknown') throw new Error('connection lost');
          return { accepted: attempts.length > 1 };
        },
      });
      scheduler.useClock(() => due - hour);
    }
    open();
    const task = await scheduler.create('agent', 'chat', hourly);
    expect(await scheduler.tickDue(due)).toBe(0);
    scheduler.stop();
    open();
    expect(await scheduler.tickDue(due + hour)).toBe(1);
    expect(attempts[1].messageId).toBe(attempts[0].messageId);
    expect(await scheduler.tickDue(due + hour)).toBe(1);
    expect(attempts[2].scheduledAt).toBe(new Date(due + hour).toISOString());
    expect(await scheduler.tickDue(due + hour)).toBe(0);
    expect(scheduler.evidence('agent', 'chat')).toHaveLength(2);
  });

  it.each(['timed', 'manual'])('never restores a schedule deleted during %s delivery', async trigger => {
    const delivery = Promise.withResolvers<{ accepted: boolean }>();
    setup(() => delivery.promise);
    const { id } = await scheduler.create('agent', 'chat', hourly);
    const pending = trigger === 'timed' ? scheduler.tickDue(due) : scheduler.triggerNow('agent', 'chat', id);
    expect(await scheduler.delete('agent', 'chat', id)).toMatchObject({ deleted: true });
    delivery.resolve({ accepted: true });
    expect(await pending).toEqual(trigger === 'timed' ? 1 : expect.objectContaining({ triggered: true }));
    expect(scheduler.jobs('agent')).toEqual([]);
    expect(await scheduler.tickDue(due + hour)).toBe(0);
  });

  it('rechecks the rest of a due batch when an earlier delivery pauses another schedule', async () => {
    const ids: string[] = [];
    setup(async payload => {
      const other = ids.find(id => id !== payload.scheduleId)!;
      await scheduler.edit('agent', 'chat', { id: other, action: 'update', active: false });
      return { accepted: true };
    });
    ids.push((await scheduler.create('agent', 'chat', hourly)).id);
    ids.push((await scheduler.create('agent', 'chat', hourly)).id);
    expect(await scheduler.tickDue(due)).toBe(1);
    expect(scheduler.jobs('agent').map(job => job.status)).toEqual(['active', 'paused']);
  });

  it('advances the accepted occurrence while keeping edited content, session binding and both receipts', async () => {
    const timed = Promise.withResolvers<{ accepted: boolean; targetSessionId: string }>();
    setup(async payload => payload.trigger === 'timed' ? timed.promise : { accepted: true });
    const { id } = await scheduler.create('agent', 'chat', hourly);
    const other = await scheduler.create('agent', 'other', hourly);
    await scheduler.edit('agent', 'other', { id: other.id, action: 'update', active: false });
    scheduler.useClock(() => due);
    const pending = scheduler.tickDue(due);
    await scheduler.edit('agent', 'chat', { id, action: 'update', prompt: 'Edited' });
    scheduler.rebindAgentSessions('agent', 'new', 'chat');
    await scheduler.triggerNow('agent', 'new', id);
    timed.resolve({ accepted: true, targetSessionId: 'chat' });
    expect(await pending).toBe(1);
    expect(await scheduler.tickDue(due)).toBe(0);
    expect(await scheduler.view('agent', 'other', other.id)).toMatchObject({ status: 'paused' });
    expect(await scheduler.view('agent', 'new', id)).toMatchObject({
      prompt: 'Edited', scheduledAt: '2026-07-01T10:00:00.000Z', lastDelivery: { targetSessionId: 'chat' },
    });
    expect(scheduler.history('agent', 'new', id)).toMatchObject({ records: [{ prompt: 'Edited' }, { prompt: 'Original' }] });
  });

  it.each([
    { trigger: 'timed', active: true },
    { trigger: 'timed', active: false },
    { trigger: 'manual', active: false },
  ])('preserves a reschedule during $trigger delivery (active=$active)', async ({ trigger, active }) => {
    const delivery = Promise.withResolvers<{ accepted: boolean }>();
    setup(() => delivery.promise);
    const { id } = await scheduler.create('agent', 'chat', hourly);
    scheduler.useClock(() => due);
    const pending = trigger === 'timed' ? scheduler.tickDue(due) : scheduler.triggerNow('agent', 'chat', id);
    await scheduler.edit('agent', 'chat', { id, action: 'update', active, rrule: 'DTSTART:20260701T120000Z\nRRULE:FREQ=DAILY' });
    delivery.resolve({ accepted: true });
    await pending;
    expect(await scheduler.view('agent', 'chat', id)).toMatchObject({
      status: active ? 'active' : 'paused', scheduledAt: '2026-07-01T12:00:00.000Z', lastDelivery: { targetSessionId: 'chat' },
    });
    expect(await scheduler.tickDue(due + 3 * hour)).toBe(active ? 1 : 0);
  });
});
