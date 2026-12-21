import { describe, expect, it } from 'vitest';
import {
  HostScheduleInputError,
  nextOccurrenceForRecord,
  nextRRuleOccurrence,
  parseRRule,
  type HostScheduleRecord,
} from '../src/index.js';

function collectOccurrences(rrule: string, fromIso: string, count: number): string[] {
  const parsed = parseRRule(rrule);
  const out: string[] = [];
  let cursor = Date.parse(fromIso);
  for (let i = 0; i < count; i++) {
    const nextMs = nextRRuleOccurrence(parsed, cursor);
    if (nextMs === undefined) break;
    out.push(new Date(nextMs).toISOString().slice(0, 10));
    cursor = nextMs;
  }
  return out;
}

describe('CLI-9: RFC 5545 BYWEEKNO filtering & ordinal BYDAY rejection in recurrence.ts', () => {
  it('rejects BYDAY ordinals combined with BYWEEKNO and rejects BYWEEKNO outside FREQ=YEARLY', () => {
    expect(() =>
      parseRRule('DTSTART:20260101T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=10;BYDAY=1MO'),
    ).toThrow(HostScheduleInputError);
    expect(() =>
      parseRRule('DTSTART:20260101T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=10;BYDAY=-1FR'),
    ).toThrow(/Ordinal BYDAY cannot combine with BYWEEKNO/);
    expect(() =>
      parseRRule('DTSTART:20260101T090000Z\nRRULE:FREQ=MONTHLY;BYWEEKNO=2'),
    ).toThrow(/BYWEEKNO requires YEARLY/);
  });

  it('expands and filters positive, negative, 53-week, WKST, and cross-year boundary BYWEEKNO dates matching RFC 5545 / DSH RRule', () => {
    expect(
      collectOccurrences(
        'DTSTART:20260101T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=10',
        '2026-01-01T00:00:00Z',
        12,
      ),
    ).toEqual([
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
      '2026-03-05',
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
      '2027-03-08',
      '2027-03-09',
      '2027-03-10',
      '2027-03-11',
      '2027-03-12',
    ]);

    expect(
      collectOccurrences(
        'DTSTART:20260105T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=10;BYDAY=MO,FR',
        '2026-01-01T00:00:00Z',
        8,
      ),
    ).toEqual([
      '2026-03-02',
      '2026-03-06',
      '2027-03-08',
      '2027-03-12',
      '2028-03-06',
      '2028-03-10',
      '2029-03-05',
      '2029-03-09',
    ]);

    expect(
      collectOccurrences(
        'DTSTART:20240101T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=1',
        '2024-01-01T00:00:00Z',
        12,
      ),
    ).toEqual([
      '2024-01-01',
      '2024-01-02',
      '2024-01-03',
      '2024-01-04',
      '2024-01-05',
      '2024-01-06',
      '2024-01-07',
      '2024-12-30',
      '2024-12-31',
      '2025-01-01',
      '2025-01-02',
      '2025-01-03',
    ]);

    expect(
      collectOccurrences(
        'DTSTART:20200101T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=-1',
        '2020-01-01T00:00:00Z',
        12,
      ),
    ).toEqual([
      '2020-12-28',
      '2020-12-29',
      '2020-12-30',
      '2020-12-31',
      '2021-01-01',
      '2021-01-02',
      '2021-01-03',
      '2021-12-27',
      '2021-12-28',
      '2021-12-29',
      '2021-12-30',
      '2021-12-31',
    ]);

    expect(
      collectOccurrences(
        'DTSTART:20260101T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=53;BYDAY=TH',
        '2026-01-01T00:00:00Z',
        5,
      ),
    ).toEqual(['2026-12-31', '2032-12-30', '2037-12-31', '2043-12-31', '2048-12-31']);

    expect(
      collectOccurrences(
        'DTSTART:20260101T090000Z\nRRULE:FREQ=YEARLY;WKST=SU;BYWEEKNO=1;BYDAY=SU',
        '2026-01-01T00:00:00Z',
        6,
      ),
    ).toEqual(['2026-01-04', '2027-01-03', '2028-01-02', '2028-12-31', '2029-12-30', '2030-12-29']);

    expect(
      collectOccurrences(
        'DTSTART:20260101T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=1;BYMONTH=1',
        '2026-01-01T00:00:00Z',
        6,
      ),
    ).toEqual(['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2027-01-04', '2027-01-05']);

    expect(
      collectOccurrences(
        'DTSTART:20260101T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=10;BYMONTHDAY=5',
        '2026-01-01T00:00:00Z',
        4,
      ),
    ).toEqual(['2026-03-05', '2029-03-05', '2030-03-05', '2031-03-05']);

    expect(
      collectOccurrences(
        'DTSTART:20260101T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=10;BYYEARDAY=61,62,100',
        '2026-01-01T00:00:00Z',
        5,
      ),
    ).toEqual(['2026-03-02', '2026-03-03', '2031-03-03', '2032-03-01', '2032-03-02']);

    const record: HostScheduleRecord = {
      id: 'sched-byweekno',
      kind: 'rrule',
      title: 'Week 10 Monday check',
      prompt: 'Run week 10 review',
      rrule: 'DTSTART:20260101T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=10;BYDAY=MO',
      scheduledAt: '2026-03-02T09:00:00.000Z',
    };
    expect(nextOccurrenceForRecord(record, Date.parse('2026-03-02T09:00:00.000Z'))).toBe(
      '2027-03-08T09:00:00.000Z',
    );
  });
});
