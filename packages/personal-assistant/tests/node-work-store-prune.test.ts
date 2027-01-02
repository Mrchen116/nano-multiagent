import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { InboxStore } from '../src/inbox.js';

describe('NodeWorkStore O(1) journal prune, migration & dedup index (R2-P09)', () => {
  it('completes steady-state prune over 2,500+ unexpired acked rows rapidly and uses partial index on dedup cleanup', () => {
    const baseMs = Date.parse('2026-12-20T00:00:00Z');
    let nowMs = baseMs;
    const dir = mkdtempSync(join(tmpdir(), 'nano-prune-steady-'));
    const dbPath = join(dir, 'global.sqlite3');
    const inbox = new InboxStore(dbPath, () => nowMs);
    try {
      inbox.append({
        event_id: 's1:registered',
        root_agent_id: 'a1',
        session_id: 's1',
        type: 'session_registered',
        observed_at: new Date(baseMs).toISOString(),
        payload: { scope: 'global_main', runtime: 'dsh' },
      });
      const raw = new DatabaseSync(dbPath);
      const insert = raw.prepare('INSERT INTO journal(seq,event_id,event,observed_at) VALUES(?,?,?,?)');
      const payloadPad = 'P'.repeat(8_000);
      raw.exec('BEGIN');
      for (let seq = 2; seq <= 2_501; seq++) {
        const obs = new Date(baseMs + seq * 1_000).toISOString();
        const body = JSON.stringify({
          seq,
          event_id: `ev-${seq}`,
          root_agent_id: 'a1',
          session_id: 's1',
          turn_id: `t-${seq % 20}`,
          type: 'message',
          observed_at: obs,
          payload: { text: payloadPad },
        });
        insert.run(seq, `ev-${seq}`, body, obs);
      }
      raw.exec('COMMIT');

      // Verify SQLite uses the partial index for ephemeral dedup pruning.
      const plan = raw
        .prepare('EXPLAIN QUERY PLAN DELETE FROM node_work_event_dedup WHERE durable=0 AND observed_at<?')
        .all(baseMs) as { detail: string }[];
      expect(plan.some(step => step.detail.includes('node_work_event_dedup_ephemeral'))).toBe(true);
      raw.close();

      inbox.acknowledge(2_501);
      // Still within the 3-day retention window -> 0 rows prunable.
      nowMs = baseMs + 2 * 86_400_000;
      const start = performance.now();
      const stats = inbox.pruneWorkStorage({ nowMs });
      const elapsedMs = performance.now() - start;

      expect(stats.prunedJournalRows).toBe(0);
      expect(stats.journalFloor).toBe(0);
      expect(inbox.journalSeq).toBe(2_501);
      expect(elapsedMs).toBeLessThan(1_000);
    } finally {
      inbox.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves observed_at on purgeAgent redactions and halts prefix pruning at non-redacted NULL, empty-string, and out-of-order barriers', () => {
    const baseMs = Date.parse('2026-12-10T00:00:00Z');
    let nowMs = baseMs;
    const dir = mkdtempSync(join(tmpdir(), 'nano-prune-barriers-'));
    const dbPath = join(dir, 'global.sqlite3');
    const inbox = new InboxStore(dbPath, () => nowMs);
    try {
      const oldIso = new Date(baseMs).toISOString();
      const freshIso = new Date(baseMs + 3 * 86_400_000).toISOString();

      // seq 1, 2: expired (agent a1)
      inbox.append({
        event_id: 'e1',
        root_agent_id: 'a1',
        session_id: 's1',
        type: 'session_registered',
        observed_at: oldIso,
        payload: { scope: 'global_main' },
      });
      inbox.append({
        event_id: 'e2',
        root_agent_id: 'a1',
        session_id: 's1',
        turn_id: 't1',
        type: 'turn_started',
        observed_at: oldIso,
        payload: { origin: 'inbox' },
      });
      // seq 3: agent a2 -> redacted by purgeAgent; observed_at is preserved so it never deadlocks pruning
      inbox.append({
        event_id: 'e3',
        root_agent_id: 'a2',
        session_id: 's2',
        type: 'session_registered',
        observed_at: oldIso,
        payload: { scope: 'global_main' },
      });
      // seq 4: expired row behind redacted entry
      inbox.append({
        event_id: 'e4',
        root_agent_id: 'a1',
        session_id: 's1',
        turn_id: 't1',
        type: 'turn_end',
        observed_at: oldIso,
        payload: { status: 'completed' },
      });

      inbox.deletionWork('a2');
      inbox.purgeAgent('a2', ['s2']);

      const raw = new DatabaseSync(dbPath);
      const redactedObs = raw.prepare('SELECT observed_at FROM journal WHERE seq=3').get() as { observed_at: string | null };
      expect(redactedObs.observed_at).toBe(oldIso);

      // seq 5: non-redacted NULL observed_at barrier, seq 6: empty-string barrier, seq 7: old, seq 8: fresh out-of-order, seq 9: old
      raw
        .prepare('INSERT INTO journal(seq,event_id,event,observed_at) VALUES(?,?,?,?)')
        .run(
          5,
          'e5',
          JSON.stringify({ seq: 5, event_id: 'e5', root_agent_id: 'a1', session_id: 's1', type: 'turn_end', payload: {} }),
          null,
        );
      raw
        .prepare('INSERT INTO journal(seq,event_id,event,observed_at) VALUES(?,?,?,?)')
        .run(
          6,
          'e6',
          JSON.stringify({ seq: 6, event_id: 'e6', root_agent_id: 'a1', session_id: 's1', type: 'turn_end', observed_at: '', payload: {} }),
          '',
        );
      raw
        .prepare('INSERT INTO journal(seq,event_id,event,observed_at) VALUES(?,?,?,?)')
        .run(
          7,
          'e7',
          JSON.stringify({ seq: 7, event_id: 'e7', root_agent_id: 'a1', session_id: 's1', type: 'turn_end', observed_at: oldIso, payload: {} }),
          oldIso,
        );
      raw
        .prepare('INSERT INTO journal(seq,event_id,event,observed_at) VALUES(?,?,?,?)')
        .run(
          8,
          'e8',
          JSON.stringify({ seq: 8, event_id: 'e8', root_agent_id: 'a1', session_id: 's1', type: 'turn_end', observed_at: freshIso, payload: {} }),
          freshIso,
        );
      raw
        .prepare('INSERT INTO journal(seq,event_id,event,observed_at) VALUES(?,?,?,?)')
        .run(
          9,
          'e9',
          JSON.stringify({ seq: 9, event_id: 'e9', root_agent_id: 'a1', session_id: 's1', type: 'turn_end', observed_at: oldIso, payload: {} }),
          oldIso,
        );
      raw.close();

      inbox.acknowledge(9);
      nowMs = baseMs + 4 * 86_400_000;

      // Redacted seq 3 is pruned cleanly along with seq 1..4; halts at non-redacted NULL barrier (seq 5).
      const firstPass = inbox.pruneWorkStorage({ nowMs });
      expect(firstPass.prunedJournalRows).toBe(4);
      expect(firstPass.journalFloor).toBe(4);
      expect(inbox.journalSeq).toBe(9);

      // Remove seq 5 NULL barrier -> seq 5 pruned, stops at seq 6 (empty-string observed_at).
      const raw2 = new DatabaseSync(dbPath);
      raw2.prepare('UPDATE journal SET observed_at=? WHERE seq=5').run(oldIso);
      raw2.close();
      const secondPass = inbox.pruneWorkStorage({ nowMs });
      expect(secondPass.prunedJournalRows).toBe(1); // seq 5
      expect(secondPass.journalFloor).toBe(5);

      // Remove seq 6 empty barrier -> seq 6 & 7 pruned, stops at seq 8 (out-of-order fresh timestamp, blocking seq 9).
      const raw3 = new DatabaseSync(dbPath);
      raw3.prepare('UPDATE journal SET observed_at=? WHERE seq=6').run(oldIso);
      raw3.close();
      const thirdPass = inbox.pruneWorkStorage({ nowMs });
      expect(thirdPass.prunedJournalRows).toBe(2); // seq 6 & 7
      expect(thirdPass.journalFloor).toBe(7);

      const rawCheck = new DatabaseSync(dbPath);
      const remainingSeqs = (rawCheck.prepare('SELECT seq FROM journal ORDER BY seq').all() as { seq: number }[]).map(r => r.seq);
      rawCheck.close();
      expect(remainingSeqs).toEqual([8, 9]);
    } finally {
      inbox.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auto-migrates legacy journal table without observed_at column and handles corrupt JSON safely', () => {
    const baseMs = Date.parse('2026-12-01T00:00:00Z');
    const oldIso = new Date(baseMs).toISOString();
    const freshIso = new Date(baseMs + 5 * 86_400_000).toISOString();
    const dir = mkdtempSync(join(tmpdir(), 'nano-prune-migrate-'));
    const dbPath = join(dir, 'global.sqlite3');

    // Construct a realistic legacy database lacking journal.observed_at.
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE journal(seq INTEGER PRIMARY KEY, event_id TEXT UNIQUE, event TEXT);
      CREATE INDEX journal_root_agent ON journal(json_extract(event,'$.root_agent_id'));
      CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO metadata VALUES('journal', 'legacy-journal-1');
      INSERT INTO metadata VALUES('through', '5');
    `);
    legacy
      .prepare('INSERT INTO journal VALUES(1,?,?)')
      .run('old-1', JSON.stringify({ seq: 1, event_id: 'old-1', root_agent_id: 'a1', session_id: 's1', type: 'session_registered', observed_at: oldIso, payload: { scope: 'global_main' } }));
    legacy
      .prepare('INSERT INTO journal VALUES(2,?,?)')
      .run('old-2', JSON.stringify({ seq: 2, event_id: 'old-2', root_agent_id: 'a1', session_id: 's1', turn_id: 't1', type: 'turn_started', observed_at: oldIso, payload: { origin: 'inbox' } }));
    // Non-string observed_at + invalid event shape at seq 3 must migrate to NULL barrier without throwing.
    legacy
      .prepare('INSERT INTO journal VALUES(3,?,?)')
      .run('corrupt-3', JSON.stringify({ seq: 3, event_id: 'corrupt-3', observed_at: 12345 }));
    // Redacted row without observed_at at seq 4.
    legacy
      .prepare('INSERT INTO journal VALUES(4,?,?)')
      .run('redacted-4', JSON.stringify({ seq: 4, event_id: 'redacted-4', root_agent_id: 'a2', session_id: 'redacted', type: 'work_redacted', payload: {} }));
    legacy
      .prepare('INSERT INTO journal VALUES(5,?,?)')
      .run('fresh-5', JSON.stringify({ seq: 5, event_id: 'fresh-5', root_agent_id: 'a1', session_id: 's1', turn_id: 't1', type: 'turn_end', observed_at: freshIso, payload: { status: 'completed' } }));
    legacy.close();

    const inbox = new InboxStore(dbPath, () => baseMs + 6 * 86_400_000);
    try {
      const check = new DatabaseSync(dbPath);
      const cols = (check.prepare('PRAGMA table_info(journal)').all() as { name: string }[]).map(c => c.name);
      expect(cols).toContain('observed_at');
      const rows = check.prepare('SELECT seq, observed_at FROM journal ORDER BY seq').all() as {
        seq: number;
        observed_at: string | null;
      }[];
      expect(rows).toEqual([
        { seq: 1, observed_at: oldIso },
        { seq: 2, observed_at: oldIso },
        { seq: 3, observed_at: null },
        { seq: 4, observed_at: null },
        { seq: 5, observed_at: freshIso },
      ]);

      // Prune deletes seq 1..2 and stops cleanly at corrupt seq 3 without throwing.
      const stats = inbox.pruneWorkStorage({ nowMs: baseMs + 6 * 86_400_000 });
      expect(stats.prunedJournalRows).toBe(2);
      expect(stats.journalFloor).toBe(2);
      expect(inbox.journalSeq).toBe(5);

      // Even if a raw non-JSON row exists (e.g. from external corruption with index dropped), prune never parses JSON.
      check.exec('DROP INDEX IF EXISTS journal_root_agent');
      check.prepare("UPDATE journal SET event='{not-valid-json', observed_at=NULL WHERE seq=3").run();
      check.close();
      const afterCorrupt = inbox.pruneWorkStorage({ nowMs: baseMs + 6 * 86_400_000 });
      expect(afterCorrupt.prunedJournalRows).toBe(0);
      expect(afterCorrupt.journalFloor).toBe(2);
    } finally {
      inbox.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('respects maxJournalDeleteRows batch cap, preserves rollover observed_at, and prunes only expired ephemeral dedup rows', () => {
    const baseMs = Date.parse('2026-11-01T00:00:00Z');
    let nowMs = baseMs;
    const dir = mkdtempSync(join(tmpdir(), 'nano-prune-batch-'));
    const dbPath = join(dir, 'global.sqlite3');
    const inbox = new InboxStore(dbPath, () => nowMs);
    try {
      inbox.append({
        event_id: 's1:registered',
        root_agent_id: 'a1',
        session_id: 's1',
        type: 'session_registered',
        observed_at: new Date(baseMs).toISOString(),
        payload: { scope: 'global_main' },
      });
      for (let i = 1; i <= 9; i++) {
        inbox.append({
          event_id: `ev-${i}`,
          root_agent_id: 'a1',
          session_id: 's1',
          turn_id: `t-${i}`,
          type: 'turn_started',
          observed_at: new Date(baseMs + i * 1_000).toISOString(),
          payload: { origin: 'inbox' },
        });
      }
      inbox.acknowledge(10);

      // Advance 35 days: both 3-day journal and 30-day ephemeral dedup rows expire.
      nowMs = baseMs + 35 * 86_400_000;
      const batch1 = inbox.pruneWorkStorage({ nowMs, maxJournalDeleteRows: 4 });
      expect(batch1.prunedJournalRows).toBe(4);
      expect(batch1.journalFloor).toBe(4);
      expect(inbox.journalSeq).toBe(10);

      // Durable dedup (`session_registered`) survives 30-day cleanup; ephemeral (`turn_started`) is pruned.
      expect(inbox.workStore.hasDedupEvent('s1:registered')).toBe(true);
      expect(inbox.workStore.hasDedupEvent('ev-1')).toBe(false);

      const batch2 = inbox.pruneWorkStorage({ nowMs, maxJournalDeleteRows: 4 });
      expect(batch2.prunedJournalRows).toBe(4);
      expect(batch2.journalFloor).toBe(8);

      const batch3 = inbox.pruneWorkStorage({ nowMs, maxJournalDeleteRows: 4 });
      expect(batch3.prunedJournalRows).toBe(2);
      expect(batch3.journalFloor).toBe(10);

      // Rollover re-seeds session_registered with non-null observed_at populated in the scalar column.
      inbox.rolloverJournal();
      const raw = new DatabaseSync(dbPath);
      const seeded = raw.prepare('SELECT seq, observed_at FROM journal ORDER BY seq').all() as {
        seq: number;
        observed_at: string | null;
      }[];
      raw.close();
      expect(seeded).toHaveLength(1);
      expect(seeded[0]!.observed_at).toBe(new Date(baseMs).toISOString());
    } finally {
      inbox.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
