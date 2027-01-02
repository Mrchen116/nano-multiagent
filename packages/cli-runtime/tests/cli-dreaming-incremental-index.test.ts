import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { CliDreamingRunner, CliMainRuntime, HostEventLedger } from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const refs = {
  messageRef: (_agentId: string, id: string) => id,
  conversationRef: (_agentId: string, id: string) => id,
};

function appendToolPair(
  ledger: HostEventLedger,
  sessionId: string,
  turn: number,
  callId: string,
  name: string,
  args: object,
  result: object,
  time = Date.now(),
) {
  ledger.appendEvent(sessionId, turn, 'tool/call', { turn, name, callId, arguments: JSON.stringify(args) }, time);
  ledger.appendEvent(
    sessionId,
    turn,
    'tool/result',
    { turn, message: { toolCallId: callId, isError: false, content: [{ type: 'text', text: JSON.stringify(result) }] } },
    time,
  );
}

describe('Dreaming incremental scan watermark, pending pruning, and O(1) activity lookup (R2-P14)', () => {
  it('achieves zero events scan and zero JSON.parse on 2,400+ consumed events and omits consumed taskReads', () => {
    const home = makeTempDir('nano-dream-idx-scale-');
    const ledger = new HostEventLedger(home);
    const agentId = 'agent-scale';
    const sessionId = 'sess-scale';
    const policy = { revision: '1', allowed: ['c_main'], excluded: [] as string[] };

    try {
      ledger.ensureSession({
        sessionId,
        agentId,
        conversationId: 'global:agent-scale',
        mainRuntime: 'codex',
        revision: 'r1',
        cwd: home,
        ownerId: 'u_owner',
      });

      // Seed 1,200 tool/call + 1,200 tool/result pairs (= 2,400 events), including 10 with task_graph.
      for (let i = 0; i < 1_200; i += 1) {
        const text = i < 10 ? JSON.stringify({ type: 'task_graph', title: `task-${i}` }) : `fact-${i}`;
        appendToolPair(
          ledger,
          sessionId,
          1,
          `call-${i}`,
          'inbox',
          { action: 'read', target: 'c_main' },
          {
            target: 'c_main',
            delivery: 'participant',
            messages: [{ id: `m-${i}`, sender: { id: 'u_owner', type: 'user', is_owner: true }, content: [{ type: 'text', text }] }],
          },
          1_700_000_000_000 + i,
        );
      }

      // Consume all batches until empty.
      let batchCount = 0;
      let totalTaskReadsBeforeConfirm = 0;
      while (true) {
        const batch = ledger.dreamingBatch(agentId, refs, policy);
        if (!batch.keys.length) break;
        batchCount += 1;
        totalTaskReadsBeforeConfirm += batch.taskReads.length;
        ledger.confirmDreamingBatch(batch.keys);
      }
      expect(batchCount).toBeGreaterThanOrEqual(1);
      expect(totalTaskReadsBeforeConfirm).toBe(10);

      // Verify idle dreamingBatch performs 0 JSON.parse calls and has 0 pending rows & 0 consumed taskReads.
      const db = (ledger as unknown as { db: DatabaseSync }).db;
      const pendingCount = (db.prepare('SELECT COUNT(*) AS cnt FROM dreaming_pending_events').get() as { cnt: number }).cnt;
      expect(pendingCount).toBe(0);

      const parseSpy = vi.spyOn(JSON, 'parse');
      const idle = ledger.dreamingBatch(agentId, refs, policy);
      expect(idle.reason).toBe('no_new_transcript');
      expect(idle.keys).toEqual([]);
      expect(idle.taskReads).toEqual([]);
      expect(parseSpy).not.toHaveBeenCalled();

      // Appending one new non-task message must NOT re-surface any of the 10 consumed historical taskReads.
      parseSpy.mockRestore();
      appendToolPair(
        ledger,
        sessionId,
        2,
        'call-fresh',
        'inbox',
        { action: 'read', target: 'c_main' },
        {
          target: 'c_main',
          delivery: 'participant',
          messages: [{ id: 'm-fresh', sender: { id: 'u_owner', type: 'user', is_owner: true }, content: [{ type: 'text', text: 'new note' }] }],
        },
        1_700_000_099_000,
      );
      const fresh = ledger.dreamingBatch(agentId, refs, policy);
      expect(fresh.keys).toHaveLength(1);
      expect(fresh.taskReads).toEqual([]);
      expect(fresh.transcript).toContain('new note');
    } finally {
      ledger.close();
    }
  });

  it('preserves all 6 semantic boundaries: late tool/result, policy re-enable, reversible input withdrawal, manual already_processed, and restrictDreamingSource', () => {
    const home = makeTempDir('nano-dream-idx-bounds-');
    const ledger = new HostEventLedger(home);
    const agentId = 'agent-bounds';
    const sessionId = 'sess-bounds';

    try {
      ledger.ensureSession({
        sessionId,
        agentId,
        conversationId: 'c_direct',
        mainRuntime: 'codex',
        revision: 'r1',
        cwd: home,
        ownerId: 'u_owner',
      });

      // 1. Late tool/result arriving in a subsequent batch after tool/call was already scanned.
      ledger.appendEvent(sessionId, 5, 'tool/call', {
        turn: 5,
        name: 'inbox',
        callId: 'late-call',
        arguments: JSON.stringify({ action: 'read', target: 'c_open' }),
      });
      const beforeResult = ledger.dreamingBatch(agentId, refs, { revision: '1', allowed: ['c_open'], excluded: [] });
      expect(beforeResult.keys).toEqual([]);

      ledger.appendEvent(sessionId, 5, 'tool/result', {
        turn: 5,
        message: {
          toolCallId: 'late-call',
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              target: 'c_open',
              delivery: 'participant',
              messages: [{ id: 'm-late', sender: { id: 'u_owner', type: 'user', is_owner: true }, content: [{ type: 'text', text: 'late payload' }] }],
            }),
          }],
        },
      });
      const afterResult = ledger.dreamingBatch(agentId, refs, { revision: '1', allowed: ['c_open'], excluded: [] });
      expect(afterResult.transcript).toContain('late payload');
      ledger.confirmDreamingBatch(afterResult.keys);

      // 2. Manual request on already-consumed (pruned) message returns already_processed, unknown returns invalid_request_ref.
      const dupReq = ledger.dreamingBatch(
        agentId,
        refs,
        { revision: '1', allowed: ['c_open'], excluded: [] },
        { sessionId, turn: 5, requestRef: 'm-late' },
      );
      expect(dupReq.reason).toBe('already_processed');
      const badReq = ledger.dreamingBatch(
        agentId,
        refs,
        { revision: '1', allowed: ['c_open'], excluded: [] },
        { sessionId, turn: 5, requestRef: 'm-nonexistent' },
      );
      expect(badReq.reason).toBe('invalid_request_ref');

      // 3. PA policy excluded -> retained in pending -> re-enabled -> delivered!
      appendToolPair(
        ledger,
        sessionId,
        6,
        'policy-call',
        'inbox',
        { action: 'read', target: 'c_toggle' },
        {
          target: 'c_toggle',
          delivery: 'participant',
          messages: [{ id: 'm-toggle', sender: { id: 'u_owner', type: 'user', is_owner: true }, content: [{ type: 'text', text: 're-enabled secret' }] }],
        },
      );
      const excludedBatch = ledger.dreamingBatch(agentId, refs, { revision: '1', allowed: ['c_open'], excluded: ['c_toggle'] });
      expect(excludedBatch.keys).toEqual([]);
      const reEnabledBatch = ledger.dreamingBatch(agentId, refs, { revision: '2', allowed: ['c_open', 'c_toggle'], excluded: [] });
      expect(reEnabledBatch.transcript).toContain('re-enabled secret');
      ledger.confirmDreamingBatch(reEnabledBatch.keys);

      // 4. Reversible inputs.status='withdrawn' -> retained -> restored to 'accepted' -> delivered!
      const directEv = ledger.appendEvent(sessionId, 7, 'user/message', {
        id: 'inp-rev',
        source: { kind: 'human', channel: 'web_relay', messageId: 'm-rev', actorId: 'u_owner' },
        content: [{ type: 'text', text: 'reversible direct note' }],
      });
      ledger.recordInput({ inputId: 'inp-rev', sessionId, seq: directEv.seq, turn: 7, content: [], status: 'withdrawn' });
      const whileWithdrawn = ledger.dreamingBatch(agentId, refs, undefined, { sessionId, turn: 7, requestRef: 'm-rev' });
      expect(whileWithdrawn.reason).toBe('invalid_request_ref');

      ledger.recordInput({ inputId: 'inp-rev', sessionId, seq: directEv.seq, turn: 7, content: [], status: 'accepted' });
      const afterRestore = ledger.dreamingBatch(agentId, refs, undefined, { sessionId, turn: 7, requestRef: 'm-rev' });
      expect(afterRestore.reason).toBeUndefined();
      expect(afterRestore.transcript).toContain('reversible direct note');
      ledger.confirmDreamingBatch(afterRestore.keys);

      // 5. Irreversible restrictDreamingSource purges pending/open items permanently.
      appendToolPair(
        ledger,
        sessionId,
        8,
        'restricted-call',
        'inbox',
        { action: 'read', target: 'c_open' },
        {
          target: 'c_open',
          delivery: 'participant',
          messages: [{ id: 'm-restricted', sender: { id: 'u_owner', type: 'user', is_owner: true }, content: [{ type: 'text', text: 'should vanish' }] }],
        },
      );
      ledger.dreamingBatch(agentId, refs, { revision: '1', allowed: ['c_open'], excluded: ['c_open'] });
      ledger.restrictDreamingSource({ sessionId, toolCallId: 'restricted-call' });
      const afterRestrict = ledger.dreamingBatch(agentId, refs, { revision: '2', allowed: ['c_open'], excluded: [] });
      expect(afterRestrict.keys).toEqual([]);
    } finally {
      ledger.close();
    }
  });

  it('maintains O(1) latestBusinessEventTime across upgrades and skips activity queries on non-due ticks', async () => {
    const home = makeTempDir('nano-dream-idx-activity-');
    // 1. Simulate a legacy ledger DB created without sessions.last_business_event_time.
    const legacyDb = new DatabaseSync(join(home, 'cli-ledger.sqlite3'));
    legacyDb.exec(`
      CREATE TABLE sessions (
        session_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL DEFAULT '',
        main_runtime TEXT NOT NULL,
        cli_session_id TEXT,
        model TEXT,
        reasoning_effort TEXT,
        revision TEXT NOT NULL DEFAULT '',
        cwd TEXT NOT NULL DEFAULT '',
        owner_id TEXT NOT NULL DEFAULT '',
        owner_ref TEXT,
        config_dirty INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE events (
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        turn INTEGER NOT NULL,
        time INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (session_id, seq)
      );
      INSERT INTO sessions VALUES ('s-old', 'a1', 'c1', 'codex', NULL, NULL, NULL, 'r1', '.', 'owner', NULL, 0, 100);
      INSERT INTO events VALUES ('s-old', 0, 1, 5000, 'tool/result', '{"message":{"toolCallId":"c1"}}');
      INSERT INTO events VALUES ('s-old', 1, 2, 9000, 'user/message', '{"source":{"channel":"heartbeat"}}');
    `);
    legacyDb.close();

    // Opening HostEventLedger backfills last_business_event_time (5000, ignoring heartbeat 9000) and indexes sessions(agent_id).
    const ledger = new HostEventLedger(home);
    try {
      expect(ledger.latestBusinessEventTime('a1')).toBe(5000);
      // ensureSession must not clobber last_business_event_time and must normalize nullable ownerId/conversationId.
      ledger.ensureSession({
        sessionId: 's-old',
        agentId: 'a1',
        conversationId: 'c1',
        mainRuntime: 'codex',
        revision: 'r2',
        cwd: home,
        ownerId: 'owner',
      });
      expect(ledger.latestBusinessEventTime('a1')).toBe(5000);
      const nullOwner = ledger.ensureSession({
        sessionId: 's-null-owner',
        agentId: 'a1',
        conversationId: null,
        mainRuntime: 'codex',
        revision: 'r2',
        cwd: home,
        ownerId: null,
      } as never);
      expect(nullOwner.ownerId).toBe('');

      // Internal channels do not advance watermark; real user/message and tool/result do.
      ledger.appendEvent('s-old', 3, 'user/message', { source: { channel: 'proactive_nightly' } }, 12_000);
      expect(ledger.latestBusinessEventTime('a1')).toBe(5000);
      ledger.appendEvent('s-old', 4, 'user/message', { source: { channel: 'web', kind: 'human' } }, 15_000);
      expect(ledger.latestBusinessEventTime('a1')).toBe(15_000);

      // Verify SQLite query plan uses idx_sessions_agent without touching events.
      const db = (ledger as unknown as { db: DatabaseSync }).db;
      const plan = db
        .prepare('EXPLAIN QUERY PLAN SELECT MAX(last_business_event_time) AS max_time FROM sessions WHERE agent_id = ?')
        .all('a1') as Array<{ detail?: string }>;
      expect(plan.map(p => p.detail).join(' ')).toContain('idx_sessions_agent');
    } finally {
      ledger.close();
    }

    // 2. Verify CliDreamingRunner.tick() skips activity lookups when not due, and queries latestBusinessEventTime ONCE when due.
    const cfg: AgentConfiguration = {
      agentId: 'a1',
      agentHome: home,
      workspace: home,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      revision: 'r2',
      mode: 'global',
      features: { dreaming: true },
    };
    const runtime = new CliMainRuntime({ agents: [cfg] });
    const getLastActivityAt = vi.fn((id: string) => runtime.getLiveLastActivityAtForAgent(id));
    const runner = new CliDreamingRunner({
      getConfig: () => cfg,
      getMemoryContext: id => runtime.dreamingContext(id),
      references: refs,
      timeZone: () => 'Asia/Shanghai',
      getLastActivityAt,
    });

    try {
      const ctx = (await runtime.dreamingContext('a1'))!;
      // Seed state completed for 2026-12-26 cycle (2026-12-26 14:00 Asia/Shanghai = 06:00Z).
      const daytime = Date.parse('2026-12-26T06:00:00Z');
      ctx.ledger.saveDreamingState({
        agentId: 'a1',
        activationAt: daytime - 3_600_000,
        lastCompletedCycle: '2026-12-26',
        lastConsolidatedCycle: '2026-12-26',
        failures: 0,
        integratedTaskContextIds: [],
        proactivitySignalsMd: null,
        lastError: null,
        updatedAt: daytime,
      });

      const latestSpy = vi.spyOn(ctx.ledger, 'latestBusinessEventTime');

      // Non-due daytime tick must return already_ran_cycle with ZERO activity queries!
      const nonDue = await runner.tick('a1', daytime);
      expect(nonDue.reason).toBe('already_ran_cycle');
      expect(getLastActivityAt).not.toHaveBeenCalled();
      expect(latestSpy).not.toHaveBeenCalled();

      // Due tick (2026-12-27 03:05 Asia/Shanghai = 2026-12-26T19:05:00Z) with recent activity -> not_quiet,
      // calling latestBusinessEventTime strictly ONCE (no duplicate bridge+runner query).
      const dueTime = Date.parse('2026-12-26T19:05:00Z');
      ctx.ledger.appendEvent('s-old', 5, 'tool/result', { message: { toolCallId: 'recent' } }, dueTime - 60_000);
      const dueRes = await runner.tick('a1', dueTime);
      expect(dueRes.reason).toBe('not_quiet');
      expect(getLastActivityAt).toHaveBeenCalledTimes(1);
      expect(latestSpy).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.shutdown();
    }
  });
});
