import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  GlobalAgent,
  UNSOURCED_PUBLICATION_PRUNE_HORIZON_MS,
  resolveUnsourcedPublicationPruneGuard,
} from '../src/global-agent.js';
import { InboxStore } from '../src/inbox.js';
import { SQLITE_JOURNAL_SIZE_LIMIT_BYTES, SQLITE_RECLAIM_MIN_INTERVAL_MS, reclaimSqliteSpace } from '../src/sqlite.js';
import { NodeStore } from '../src/store.js';

describe('SQLite storage pruning deadlocks & WAL bounds (bugfix-1281)', () => {
  it('unblocks journal pruning past legacy work_redacted rows with NULL observed_at while keeping corrupt/non-redacted barriers', () => {
    const baseMs = Date.parse('2026-12-01T00:00:00Z');
    let nowMs = baseMs;
    const dir = mkdtempSync(join(tmpdir(), 'nano-1281-redacted-'));
    const dbPath = join(dir, 'global.sqlite3');
    const inbox = new InboxStore(dbPath, () => nowMs);
    try {
      const oldIso = new Date(baseMs).toISOString();
      const freshIso = new Date(baseMs + 5 * 86_400_000).toISOString();
      const raw = new DatabaseSync(dbPath);
      const insert = raw.prepare('INSERT INTO journal(seq,event_id,event,observed_at) VALUES(?,?,?,?)');
      // Head row is a legacy work_redacted with observed_at=NULL (the production deadlock trigger).
      insert.run(
        1,
        'red-1',
        JSON.stringify({ seq: 1, event_id: 'red-1', root_agent_id: 'gone', session_id: 'redacted', type: 'work_redacted', payload: {} }),
        null,
      );
      insert.run(
        2,
        'old-2',
        JSON.stringify({ seq: 2, event_id: 'old-2', root_agent_id: 'a1', session_id: 's1', type: 'turn_end', observed_at: oldIso, payload: {} }),
        oldIso,
      );
      // Mid-prefix legacy work_redacted with empty observed_at.
      insert.run(
        3,
        'red-3',
        JSON.stringify({ seq: 3, event_id: 'red-3', root_agent_id: 'gone', session_id: 'redacted', type: 'work_redacted', payload: {} }),
        '',
      );
      insert.run(
        4,
        'old-4',
        JSON.stringify({ seq: 4, event_id: 'old-4', root_agent_id: 'a1', session_id: 's1', type: 'turn_end', observed_at: oldIso, payload: {} }),
        oldIso,
      );
      // Fresh row stops prefix pruning cleanly.
      insert.run(
        5,
        'fresh-5',
        JSON.stringify({ seq: 5, event_id: 'fresh-5', root_agent_id: 'a1', session_id: 's1', type: 'turn_end', observed_at: freshIso, payload: {} }),
        freshIso,
      );
      raw.close();

      inbox.acknowledge(5);
      nowMs = baseMs + 4 * 86_400_000;
      const stats = inbox.pruneWorkStorage({ nowMs });
      expect(stats.prunedJournalRows).toBe(4);
      expect(stats.journalFloor).toBe(4);
      expect(inbox.journalSeq).toBe(5);
      expect(inbox.journal(0, 10).map(e => e.seq)).toEqual([5]);

      // Newly purged agent preserves its observed_at (or stamps clockNow when previously NULL).
      inbox.append({
        event_id: 'a3-ev',
        root_agent_id: 'a3',
        session_id: 's3',
        type: 'session_registered',
        observed_at: freshIso,
        payload: { scope: 'global_main' },
      });
      inbox.deletionWork('a3');
      inbox.purgeAgent('a3', ['s3']);
      const check = new DatabaseSync(dbPath);
      const a3Row = check.prepare('SELECT observed_at FROM journal WHERE seq=6').get() as { observed_at: string | null };
      check.close();
      expect(a3Row.observed_at).toBe(freshIso);
    } finally {
      inbox.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('chunks journal.observed_at backfill across >5,000 legacy rows without failing on corrupt JSON', () => {
    const baseMs = Date.parse('2026-12-01T00:00:00Z');
    const oldIso = new Date(baseMs).toISOString();
    const dir = mkdtempSync(join(tmpdir(), 'nano-1281-chunked-'));
    const dbPath = join(dir, 'global.sqlite3');

    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE journal(seq INTEGER PRIMARY KEY, event_id TEXT UNIQUE, event TEXT);
      CREATE INDEX journal_root_agent ON journal(json_extract(event,'$.root_agent_id'));
      CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO metadata VALUES('journal', 'legacy-big');
    `);
    const ins = legacy.prepare('INSERT INTO journal VALUES(?,?,?)');
    legacy.exec('BEGIN');
    for (let seq = 1; seq <= 5_400; seq++) {
      if (seq === 2_500) {
        ins.run(seq, `ev-${seq}`, JSON.stringify({ seq, event_id: `ev-${seq}`, observed_at: 12345 }));
      } else {
        ins.run(
          seq,
          `ev-${seq}`,
          JSON.stringify({
            seq,
            event_id: `ev-${seq}`,
            root_agent_id: 'a1',
            session_id: 's1',
            type: 'message',
            observed_at: oldIso,
            payload: { text: 'ok' },
          }),
        );
      }
    }
    legacy.exec('COMMIT');
    legacy.close();

    const inbox = new InboxStore(dbPath, () => baseMs + 1_000);
    try {
      const check = new DatabaseSync(dbPath);
      const populated = check.prepare('SELECT COUNT(*) AS n FROM journal WHERE observed_at=?').get(oldIso) as { n: number };
      const corrupt = check.prepare('SELECT observed_at FROM journal WHERE seq=2500').get() as { observed_at: string | null };
      const doneFlag = check.prepare("SELECT value FROM metadata WHERE key='journal_observed_at_backfill_v1'").get() as { value: string };
      const cursorRow = check.prepare("SELECT value FROM metadata WHERE key='journal_observed_at_backfill_cursor'").get();
      check.close();
      expect(populated.n).toBe(5_399);
      expect(corrupt.observed_at).toBeNull();
      expect(doneFlag.value).toBe('done');
      expect(cursorRow).toBeUndefined();
    } finally {
      inbox.close();
      rmSync(dir, { recursive: true, force: true });
    }

    // Simulate interrupted backfill: observed_at column already exists, first half populated, tail still NULL.
    const resumeDir = mkdtempSync(join(tmpdir(), 'nano-1281-resume-'));
    const resumePath = join(resumeDir, 'global.sqlite3');
    const partial = new DatabaseSync(resumePath);
    partial.exec(`
      CREATE TABLE journal(seq INTEGER PRIMARY KEY, event_id TEXT UNIQUE, event TEXT, observed_at TEXT);
      CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO metadata VALUES('journal', 'partial-j'), ('through', '20'), ('journal_observed_at_backfill_cursor', '10');
    `);
    const insPartial = partial.prepare('INSERT INTO journal(seq,event_id,event,observed_at) VALUES(?,?,?,?)');
    for (let seq = 1; seq <= 20; seq++) {
      const ev = JSON.stringify({ seq, event_id: `p-${seq}`, root_agent_id: 'a1', session_id: 's1', type: 'message', observed_at: oldIso, payload: {} });
      insPartial.run(seq, `p-${seq}`, ev, seq <= 10 ? oldIso : null);
    }
    partial.close();
    const resumed = new InboxStore(resumePath, () => baseMs + 5 * 86_400_000);
    try {
      const count = resumed.handoffDb.prepare('SELECT COUNT(*) AS n FROM journal WHERE observed_at=?').get(oldIso) as { n: number };
      expect(count.n).toBe(20);
      expect(resumed.handoffDb.prepare("SELECT value FROM metadata WHERE key='journal_observed_at_backfill_cursor'").get()).toBeUndefined();
      // Also verify legacy half-backfilled DB without any saved cursor self-heals on open.
      resumed.handoffDb.prepare("DELETE FROM metadata WHERE key='journal_observed_at_backfill_v1'").run();
      resumed.handoffDb.prepare('UPDATE journal SET observed_at=NULL WHERE seq>15').run();
    } finally {
      resumed.close();
    }
    const selfHealed = new InboxStore(resumePath, () => baseMs + 5 * 86_400_000);
    try {
      expect((selfHealed.handoffDb.prepare('SELECT COUNT(*) AS n FROM journal WHERE observed_at=?').get(oldIso) as { n: number }).n).toBe(20);
      expect(selfHealed.pruneWorkStorage({ nowMs: baseMs + 5 * 86_400_000 }).prunedJournalRows).toBe(20);
    } finally {
      selfHealed.close();
      rmSync(resumeDir, { recursive: true, force: true });
    }
  });

  it('configures auto_vacuum=INCREMENTAL and journal_size_limit=64MiB on open and truncates WAL on prune without blocking readers', () => {
    const baseMs = Date.parse('2026-12-01T00:00:00Z');
    let nowMs = baseMs;
    const dir = mkdtempSync(join(tmpdir(), 'nano-1281-wal-'));
    const inboxPath = join(dir, 'global.sqlite3');
    const nodePath = join(dir, 'node.sqlite3');

    const inbox = new InboxStore(inboxPath, () => nowMs);
    const store = new NodeStore(nodePath, 'owner');
    try {
      for (const db of [inbox.handoffDb, store.handoffDb]) {
        expect((db.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum: number }).auto_vacuum).toBe(2);
        expect((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
        expect((db.prepare('PRAGMA journal_size_limit').get() as { journal_size_limit: number }).journal_size_limit).toBe(
          SQLITE_JOURNAL_SIZE_LIMIT_BYTES,
        );
      }

      // Generate substantial WAL frames, then prune and verify WAL is truncated to 0 bytes.
      const pad = 'W'.repeat(8_000);
      for (let i = 1; i <= 40; i++) {
        inbox.append({
          event_id: `w-${i}`,
          root_agent_id: 'a1',
          session_id: 's1',
          turn_id: `t-${i}`,
          type: 'message',
          observed_at: new Date(baseMs + i * 1_000).toISOString(),
          payload: { text: pad },
        });
      }
      inbox.acknowledge(40);
      const walPath = `${inboxPath}-wal`;
      expect(existsSync(walPath)).toBe(true);
      expect(statSync(walPath).size).toBeGreaterThan(0);

      // Hold a concurrent read snapshot: reclaimSqliteSpace must return quickly without blocking.
      const reader = new DatabaseSync(inboxPath);
      reader.exec('BEGIN');
      reader.prepare('SELECT count(*) FROM journal').get();
      const t0 = performance.now();
      expect(() => reclaimSqliteSpace(inbox.handoffDb)).not.toThrow();
      expect(performance.now() - t0).toBeLessThan(1_000);
      expect((inbox.handoffDb.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout).toBe(5000);
      reader.exec('COMMIT');
      reader.close();

      nowMs = baseMs + 5 * 86_400_000;
      const stats = inbox.pruneWorkStorage({ nowMs });
      expect(stats.prunedJournalRows).toBe(40);
      expect(existsSync(walPath) ? statSync(walPath).size : 0).toBe(0);

      // Verify NodeStore also truncates WAL after pruneGlobalRuntimeEvents.
      store.bind({ agentId: 'a1', sessionId: 'g1', ownerId: 'owner', conversationId: 'global:a1', cwd: '/tmp', revision: '1' });
      store.recordEvents(
        'g1',
        Array.from({ length: 40 }, (_, i) => ({ seq: i + 1, type: 'text/delta', time: new Date(baseMs + i * 1000).toISOString(), data: { text: pad } })),
      );
      const nodeWal = `${nodePath}-wal`;
      expect(existsSync(nodeWal)).toBe(true);
      expect(statSync(nodeWal).size).toBeGreaterThan(0);
      expect(store.pruneGlobalRuntimeEvents('g1', 35, 38, 5, false)).toBe(32);
      expect(existsSync(nodeWal) ? statSync(nodeWal).size : 0).toBe(0);
      // Subsequent automatic reclaims within the throttle window are skipped; force or elapsed window re-enables.
      const now = Date.now();
      expect(reclaimSqliteSpace(store.handoffDb, { nowMs: now + 1_000 })).toBe(false);
      expect(reclaimSqliteSpace(store.handoffDb, { nowMs: now + SQLITE_RECLAIM_MIN_INTERVAL_MS + 1_000 })).toBe(true);
      expect(reclaimSqliteSpace(store.handoffDb, { nowMs: now + SQLITE_RECLAIM_MIN_INTERVAL_MS + 2_000, force: true })).toBe(true);
    } finally {
      inbox.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('drops retired usage_reports table on NodeStore open and unblocks runtime_events pruning past ancient unknown publications', async () => {
    const baseMs = Date.parse('2026-12-01T00:00:00Z');
    const dir = mkdtempSync(join(tmpdir(), 'nano-1281-pub-'));
    const nodePath = join(dir, 'node.sqlite3');
    const inboxPath = join(dir, 'global.sqlite3');

    // Seed retired usage_reports zombie table before opening NodeStore.
    const legacyNode = new DatabaseSync(nodePath);
    legacyNode.exec(`
      CREATE TABLE usage_reports(id TEXT PRIMARY KEY, acknowledged INTEGER DEFAULT 0);
      CREATE INDEX usage_reports_pending ON usage_reports(acknowledged) WHERE acknowledged=0;
      INSERT INTO usage_reports VALUES('old-1', 1);
    `);
    legacyNode.close();

    let nowMs = baseMs;
    const store = new NodeStore(nodePath, 'owner');
    const inbox = new InboxStore(inboxPath, () => nowMs);
    try {
      expect(store.handoffDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='usage_reports'").get()).toBeUndefined();

      store.bind({ agentId: 'a1', sessionId: 'g1', ownerId: 'owner', conversationId: 'global:a1', cwd: '/tmp', revision: '1' });
      store.recordEvents('g1', [
        ...Array.from({ length: 29 }, (_, idx) => ({
          seq: idx + 1,
          type: 'text/delta',
          time: new Date(baseMs + idx * 1_000).toISOString(),
          data: { turn: 1 },
        })),
        {
          seq: 30,
          type: 'tool/call',
          time: new Date(baseMs + 30_000).toISOString(),
          data: { turn: 1, callId: 'call-ancient', name: 'send_message', arguments: JSON.stringify({ target: 'c', text: 'hi' }) },
        },
        ...Array.from({ length: 230 }, (_, idx) => ({
          seq: 31 + idx,
          type: 'text/delta',
          time: new Date(baseMs + (31 + idx) * 1_000).toISOString(),
          data: { turn: 2 },
        })),
      ]);

      // 1) Fresh unsourced unknown publication protects call.seq=30 while still allowing seq < 30 to prune.
      inbox.preparePublication('g1:call-ancient', 'c', 'hi', 'a1');
      inbox.settlePublication('g1:call-ancient', 'unknown');
      const freshGuard = resolveUnsourcedPublicationPruneGuard(
        'g1',
        inbox.pendingPublications('g1'),
        callId => store.toolCall('g1', callId),
        260,
        baseMs + 60_000,
      );
      expect(freshGuard).toEqual({ protectedBeforeSeq: 30 });
      expect(store.pruneGlobalRuntimeEvents('g1', 250, 260, 20, freshGuard)).toBe(29);
      expect(store.toolCall('g1', 'call-ancient')?.seq).toBe(30);

      // 2) Missing tool/call in runtime_events does not block pruning at all.
      inbox.preparePublication('g1:call-missing', 'c', 'gone', 'a1');
      inbox.settlePublication('g1:call-missing', 'unknown');
      const missingGuard = resolveUnsourcedPublicationPruneGuard(
        'g1',
        inbox.pendingPublications('g1').filter(p => p.id === 'g1:call-missing'),
        callId => store.toolCall('g1', callId),
        260,
        baseMs + 60_000,
      );
      expect(missingGuard).toBe(false);

      // 3) Once older than horizon (3 days), ancient unknown publication no longer stalls pruning.
      const expiredNowMs = baseMs + UNSOURCED_PUBLICATION_PRUNE_HORIZON_MS + 60_000;
      const expiredGuard = resolveUnsourcedPublicationPruneGuard(
        'g1',
        inbox.pendingPublications('g1'),
        callId => store.toolCall('g1', callId),
        260,
        expiredNowMs,
      );
      expect(expiredGuard).toBe(false);

      // 4) Legacy row with updated_at=NULL and expired call.time also unblocks via call.time fallback.
      inbox.handoffDb.prepare("UPDATE publications SET updated_at=NULL WHERE id='g1:call-ancient'").run();
      const legacyExpiredGuard = resolveUnsourcedPublicationPruneGuard(
        'g1',
        inbox.pendingPublications('g1'),
        callId => store.toolCall('g1', callId),
        260,
        expiredNowMs,
      );
      expect(legacyExpiredGuard).toBe(false);
      expect(store.pruneGlobalRuntimeEvents('g1', 250, 260, 20, legacyExpiredGuard)).toBe(210);
      expect(store.events('g1', 0, 500)[0]?.seq).toBe(240);

      // 5) End-to-end GlobalAgent.recover() / projectRootPage runs with expired clock without stalling pruning.
      nowMs = expiredNowMs;
      const product = new GlobalAgent({
        nodeId: 'n1',
        ownerId: 'owner',
        agents: [{ agentId: 'a1', revision: '1', workspace: '/tmp', mode: 'global', provider: 'test', model: 'test' }],
        store,
        inbox,
        clockNow: () => nowMs,
        runtime: {
          onNotification: () => () => {},
          request: async method =>
            method === 'session.work.children'
              ? { children: [] }
              : {
                  events: [
                    { seq: 261, type: 'turn/start', time: new Date(nowMs).toISOString(), data: { turn: 3 } },
                    { seq: 262, type: 'turn/end', time: new Date(nowMs + 100).toISOString(), data: { turn: 3, reason: { kind: 'completed' } } },
                  ],
                  durable: true,
                  status: 'idle',
                },
        },
        relay: { request: async () => ({ type: 'ack', payload: { found: false } }) },
        image: async () => '',
        onError: () => {},
      });
      try {
        await product.recover();
        expect(store.cursor('g1')).toBe(262);
      } finally {
        await product.stop();
      }
    } finally {
      inbox.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
