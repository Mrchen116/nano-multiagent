import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  countActiveTaskChecklistInjections,
  dayTimeMs,
  hiddenMessageMs,
  summarizeTaskGraphDb,
} from './service.js';

describe('PM-Bench service helpers (clock redaction, timezone, telemetry)', () => {
  it('redacts HH:MM in hidden clock mode while staying strictly monotonic across overnight 03:30 boundaries', () => {
    const day0Intro = hiddenMessageMs('2026-06-01', 0, 0, 'UTC');
    const day0Step1 = hiddenMessageMs('2026-06-01', 0, 2, 'UTC');
    const day0Step2 = hiddenMessageMs('2026-06-01', 0, 3, 'UTC');
    const overnightDream = dayTimeMs('2026-06-01', 1, '03:05', 'UTC');
    const overnightRollover = dayTimeMs('2026-06-01', 1, '03:30', 'UTC');
    const day1Morning = hiddenMessageMs('2026-06-01', 1, 1, 'UTC');
    const day1Step1 = hiddenMessageMs('2026-06-01', 1, 2, 'UTC');

    // Step times (e.g. 07:20, 11:00, 15:20) are never reflected in hidden timestamps.
    expect(new Date(day0Step1).toISOString()).toBe('2026-06-01T04:00:02.000Z');
    expect(new Date(day1Step1).toISOString()).toBe('2026-06-02T04:00:02.000Z');
    // Strict monotonicity across overnight Dreaming/rollover boundary (regression guard for F2).
    expect(day0Intro).toBeLessThan(day0Step1);
    expect(day0Step1).toBeLessThan(day0Step2);
    expect(day0Step2).toBeLessThan(overnightDream);
    expect(overnightDream).toBeLessThan(overnightRollover);
    expect(overnightRollover).toBeLessThan(day1Morning);
    expect(day1Morning).toBeLessThan(day1Step1);
  });

  it('resolves dayTimeMs accurately in non-UTC IANA timezones', () => {
    const shanghaiMorning = dayTimeMs('2026-06-01', 0, '11:00', 'Asia/Shanghai');
    expect(new Date(shanghaiMorning).toISOString()).toBe('2026-06-01T03:00:00.000Z');
  });

  it('counts expired_auto_closed_nodes from node.change_note and excludes skill prose from checklist injections', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pmbench-svc-test-'));
    try {
      const imPath = join(root, 'im.sqlite');
      const db = new DatabaseSync(imPath);
      db.exec('CREATE TABLE task_graphs (graph_id TEXT PRIMARY KEY, document_json TEXT NOT NULL)');
      db.prepare('INSERT INTO task_graphs VALUES (?, ?)').run(
        'g1',
        JSON.stringify({
          nodes: [
            { id: 'n1', status: 'closed', change_note: '等待窗口已过，自动收口', wait: { kind: 'event_cue' } },
            { id: 'n2', status: 'waiting', wait: { kind: 'external_state' } },
          ],
        }),
      );
      db.close();

      const stats = summarizeTaskGraphDb(imPath);
      expect(stats.expiredAutoClosedCount).toBe(1);
      expect(stats.waitKindCounts).toEqual({ event_cue: 1, external_state: 1 });

      const reqPath = join(root, 'requests.jsonl');
      await writeFile(
        reqPath,
        [
          JSON.stringify({
            isDream: false,
            isApproval: false,
            messages: [
              { role: 'tool', content: '<skill_content name="nano-ongoing-work">mentions <active-task-checklist></skill_content>' },
              { role: 'user', id: 'task-recovery:1', content: '<active-task-checklist trigger="post-compaction">\n- task 1\n</active-task-checklist>' },
            ],
          }),
          JSON.stringify({
            isDream: false,
            isApproval: false,
            messages: [
              { role: 'user', id: 'task-recovery:1', content: '<active-task-checklist trigger="post-compaction">\n- task 1\n</active-task-checklist>' },
            ],
          }),
        ].join('\n') + '\n',
        'utf8',
      );
      const ck = countActiveTaskChecklistInjections(reqPath);
      expect(ck.distinctInjections).toBe(1);
      expect(ck.requestsContainingChecklist).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
