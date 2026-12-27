import { describe, expect, it } from 'vitest';
import { resolveDueOccurrence, type HostScheduleRecord } from '../src/scheduler/recurrence.js';

describe('Unit 5: resolveDueOccurrence across arbitrarily long offline sleeps (>10,000 steps)', () => {
  it('resolves exact latest missed occurrence for `every` after 30 days (>43,200 missed ticks)', () => {
    const start = Date.parse('2026-01-01T00:00:00.000Z');
    const now = Date.parse('2026-01-31T12:34:25.000Z');
    const record: HostScheduleRecord = {
      id: 'every-60s',
      kind: 'every',
      title: 'Minute heartbeat',
      prompt: 'ping',
      everySeconds: 60,
      scheduledAt: new Date(start).toISOString(),
    };
    const res = resolveDueOccurrence(record, now);
    expect(res).toEqual({
      dueScheduledAt: '2026-01-31T12:34:00.000Z',
      nextScheduledAt: '2026-01-31T12:35:00.000Z',
    });
  });

  it('resolves exact latest missed occurrence for `cron` (* * * * *) after 20 days (>28,800 missed ticks)', () => {
    const record: HostScheduleRecord = {
      id: 'cron-min',
      kind: 'cron',
      title: 'Every minute cron',
      prompt: 'ping',
      expression: '* * * * *',
      timeZone: 'UTC',
      scheduledAt: '2026-01-01T00:00:00.000Z',
    };
    const now = Date.parse('2026-01-21T08:15:42.000Z');
    const res = resolveDueOccurrence(record, now);
    expect(res).toEqual({
      dueScheduledAt: '2026-01-21T08:15:00.000Z',
      nextScheduledAt: '2026-01-21T08:16:00.000Z',
    });
  });

  it('resolves exact latest missed occurrence for `daily` and `weekly` after multi-year sleep', () => {
    const daily: HostScheduleRecord = {
      id: 'daily-1',
      kind: 'daily',
      title: 'Daily brief',
      prompt: 'brief',
      time: '09:00',
      timeZone: 'UTC',
      scheduledAt: '2020-01-01T09:00:00.000Z',
    };
    expect(resolveDueOccurrence(daily, Date.parse('2026-12-27T10:30:00.000Z'))).toEqual({
      dueScheduledAt: '2026-12-27T09:00:00.000Z',
      nextScheduledAt: '2026-12-28T09:00:00.000Z',
    });

    const weekly: HostScheduleRecord = {
      id: 'weekly-1',
      kind: 'weekly',
      title: 'Monday standup',
      prompt: 'standup',
      time: '09:00',
      timeZone: 'UTC',
      weekdays: [1],
      scheduledAt: '2024-01-01T09:00:00.000Z',
    };
    // 2026-12-27 is Sunday; latest Monday is 2026-12-21, next is 2026-12-28.
    expect(resolveDueOccurrence(weekly, Date.parse('2026-12-27T10:00:00.000Z'))).toEqual({
      dueScheduledAt: '2026-12-21T09:00:00.000Z',
      nextScheduledAt: '2026-12-28T09:00:00.000Z',
    });
  });

  it('resolves exact latest missed occurrence for `rrule` respecting COUNT and UNTIL after long sleep', () => {
    const minutelyUnbounded: HostScheduleRecord = {
      id: 'rrule-min',
      kind: 'rrule',
      title: 'Minutely RRULE',
      prompt: 'tick',
      rrule: 'DTSTART:20260101T000000Z\nRRULE:FREQ=MINUTELY;INTERVAL=1',
      scheduledAt: '2026-01-01T00:00:00.000Z',
    };
    expect(resolveDueOccurrence(minutelyUnbounded, Date.parse('2026-01-15T06:07:30.000Z'))).toEqual({
      dueScheduledAt: '2026-01-15T06:07:00.000Z',
      nextScheduledAt: '2026-01-15T06:08:00.000Z',
    });

    const boundedByCount: HostScheduleRecord = {
      id: 'rrule-count',
      kind: 'rrule',
      title: 'Capped RRULE',
      prompt: 'tick',
      rrule: 'DTSTART:20260101T000000Z\nRRULE:FREQ=HOURLY;COUNT=3',
      scheduledAt: '2026-01-01T00:00:00.000Z',
    };
    expect(resolveDueOccurrence(boundedByCount, Date.parse('2026-01-05T00:00:00.000Z'))).toEqual({
      dueScheduledAt: '2026-01-01T02:00:00.000Z',
      nextScheduledAt: undefined,
    });

    const boundedByUntil: HostScheduleRecord = {
      id: 'rrule-until',
      kind: 'rrule',
      title: 'Until RRULE',
      prompt: 'tick',
      rrule: 'DTSTART:20260101T000000Z\nRRULE:FREQ=DAILY;UNTIL=20260103T000000Z',
      scheduledAt: '2026-01-01T00:00:00.000Z',
    };
    expect(resolveDueOccurrence(boundedByUntil, Date.parse('2026-02-01T00:00:00.000Z'))).toEqual({
      dueScheduledAt: '2026-01-03T00:00:00.000Z',
      nextScheduledAt: undefined,
    });
  });
});
