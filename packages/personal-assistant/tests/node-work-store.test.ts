import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';

describe('NodeWorkStore & safe Node pruning (M1)', () => {
  it('bounds >32 KiB payloads on append, projects authoritative turns/items/anchors, and answers all node.work.query actions', () => {
    let nowMs = Date.parse('2026-12-19T00:00:00Z');
    const inbox = new InboxStore(':memory:', () => nowMs);
    try {
      inbox.append({
        event_id: 's1:registered',
        root_agent_id: 'a1',
        session_id: 's1',
        type: 'session_registered',
        observed_at: new Date(nowMs).toISOString(),
        payload: { scope: 'global_main', runtime: 'dsh' },
      });
      inbox.append({
        event_id: 't1:start',
        root_agent_id: 'a1',
        session_id: 's1',
        turn_id: 't1',
        type: 'turn_started',
        observed_at: new Date(nowMs).toISOString(),
        payload: { origin: 'inbox', model_id: 'gpt-6.2', started_at: new Date(nowMs).toISOString() },
      });
      inbox.append({
        event_id: 't1:tool1',
        root_agent_id: 'a1',
        session_id: 's1',
        turn_id: 't1',
        type: 'tool_end',
        observed_at: new Date(nowMs).toISOString(),
        payload: {
          call_id: 'c1',
          tool_name: 'bash',
          duration_ms: 150,
          output: `data:image/png;base64,${'A'.repeat(12_000)}\n${'X'.repeat(50_000)}`,
        },
      });
      inbox.append({
        event_id: 't1:sent',
        root_agent_id: 'a1',
        session_id: 's1',
        turn_id: 't1',
        type: 'message_sent',
        observed_at: new Date(nowMs).toISOString(),
        payload: { call_id: 'c2', message_id: 'msg-42', target: 'chat-1', text: 'Done!' },
      });
      inbox.append({
        event_id: 't1:end',
        root_agent_id: 'a1',
        session_id: 's1',
        turn_id: 't1',
        type: 'turn_end',
        observed_at: new Date(nowMs + 1000).toISOString(),
        payload: { status: 'completed', finished_at: new Date(nowMs + 1000).toISOString(), elapsed_ms: 1000 },
      });

      const view = inbox.workStore.query({ agent_id: 'a1', owner_id: 'u1', action: 'view', view_mode: 'summary' });
      expect(view.ok).toBe(true);
      if (view.ok) {
        expect(view.data.main_session_id).toBe('s1');
        expect((view.data.turns as unknown[]).length).toBe(1);
      }

      const item = inbox.workStore.query({ agent_id: 'a1', owner_id: 'u1', action: 'item', session_id: 's1', turn_id: 't1', item_id: 'tool:c1' });
      expect(item.ok).toBe(true);
      if (item.ok) {
        const p = item.data.payload as Record<string, unknown>;
        expect(p.truncated).toBe(true);
        expect(p.images_omitted).toBe(true);
        expect(Buffer.byteLength(String(p.output))).toBeLessThanOrEqual(32 * 1024);
      }

      const focus = inbox.workStore.query({ agent_id: 'a1', owner_id: 'u1', action: 'focus', message_id: 'msg-42' });
      expect(focus.ok).toBe(true);
      if (focus.ok) {
        expect((focus.data.focus as { turn: { turn_id: string } }).turn.turn_id).toBe('t1');
      }
    } finally {
      inbox.close();
    }
  });

  it('prunes acked 3-day journal without resetting journalSeq, preserves dedup/predecessors/deletionSessionIds, and supports rolloverJournal', () => {
    let nowMs = Date.parse('2026-12-10T00:00:00Z');
    const inbox = new InboxStore(':memory:', () => nowMs);
    try {
      inbox.append({
        event_id: 's0:registered',
        root_agent_id: 'a1',
        session_id: 's0',
        type: 'session_registered',
        observed_at: new Date(nowMs).toISOString(),
        payload: { scope: 'global_main', runtime: 'dsh', retired: true },
      });
      inbox.append({
        event_id: 's1:registered',
        root_agent_id: 'a1',
        session_id: 's1',
        type: 'session_registered',
        observed_at: new Date(nowMs).toISOString(),
        payload: { scope: 'global_main', runtime: 'claude', supersedes_session_id: 's0' },
      });
      inbox.append({
        event_id: 'sub1:registered',
        root_agent_id: 'a1',
        session_id: 'sub1',
        type: 'session_registered',
        observed_at: new Date(nowMs).toISOString(),
        payload: { scope: 'subagent', parent_session_id: 's1' },
      });
      const beforeSeq = inbox.journalSeq;
      expect(beforeSeq).toBe(3);
      inbox.acknowledge(3);

      // Advance 4 days -> all 3 acked journal rows are pruned, yet journalSeq stays 3 & journalFloor advances to 3!
      nowMs += 4 * 86_400_000;
      const stats = inbox.pruneWorkStorage({ nowMs });
      expect(stats.prunedJournalRows).toBe(3);
      expect(stats.journalFloor).toBe(3);
      expect(inbox.journalSeq).toBe(3);
      expect(inbox.journal(0, 10)).toEqual([]);

      // Permanent metadata survives empty journal: dedup ignores restart re-emit, lineage & deletionSessionIds intact.
      inbox.append({
        event_id: 's1:registered',
        root_agent_id: 'a1',
        session_id: 's1',
        type: 'session_registered',
        observed_at: new Date(nowMs).toISOString(),
        payload: { scope: 'global_main', runtime: 'claude', supersedes_session_id: 's0' },
      });
      expect(inbox.journalSeq).toBe(3);
      expect(inbox.runtimePredecessors('s1')).toEqual(['s0']);
      expect(inbox.deletionSessionIds('a1').sort()).toEqual(['s0', 's1', 'sub1']);

      // New event continues monotonically at seq 4 (never resets to 1).
      inbox.append({
        event_id: 't1:start',
        root_agent_id: 'a1',
        session_id: 's1',
        turn_id: 't1',
        type: 'turn_started',
        observed_at: new Date(nowMs).toISOString(),
        payload: { origin: 'inbox' },
      });
      expect(inbox.journalSeq).toBe(4);

      // Rollover creates a fresh journal_id seeded with durable session registrations while preserving turns.
      const oldId = inbox.journalId;
      const newId = inbox.rolloverJournal();
      expect(newId).not.toBe(oldId);
      expect(inbox.journalFloor).toBe(0);
      expect(inbox.throughSeq).toBe(0);
      const seeded = inbox.journal(0, 10);
      expect(seeded.every(e => e.type === 'session_registered')).toBe(true);
      expect(seeded.length).toBe(3);
    } finally {
      inbox.close();
    }
  });

  it('enforces per-agent turn quota while never evicting active turns, and blocks deleted agents', () => {
    const nowMs = Date.parse('2026-12-19T00:00:00Z');
    const inbox = new InboxStore(':memory:', () => nowMs);
    try {
      inbox.append({ event_id: 's1:registered', root_agent_id: 'a1', session_id: 's1', type: 'session_registered', observed_at: new Date(nowMs).toISOString(), payload: { scope: 'global_main' } });
      for (let i = 1; i <= 8; i++) {
        inbox.append({ event_id: `t${i}:s`, root_agent_id: 'a1', session_id: 's1', turn_id: `t${i}`, type: 'turn_started', observed_at: new Date(nowMs + i * 1000).toISOString(), payload: { origin: 'inbox' } });
        if (i !== 2) {
          inbox.append({ event_id: `t${i}:e`, root_agent_id: 'a1', session_id: 's1', turn_id: `t${i}`, type: 'turn_end', observed_at: new Date(nowMs + i * 1000 + 500).toISOString(), payload: { status: 'completed' } });
        }
      }
      const stats = inbox.pruneWorkStorage({ maxTurnsPerAgent: 4 });
      expect(stats.prunedTurns).toBe(4);
      const turns = inbox.workStore.query({ agent_id: 'a1', owner_id: 'u1', action: 'turns', session_id: 's1', limit: 20 });
      expect(turns.ok).toBe(true);
      if (turns.ok) {
        const ids = (turns.data.turns as { turn_id: string }[]).map(t => t.turn_id);
        // Active turn t2 is preserved alongside the 3 newest completed turns (t8, t7, t6).
        expect(ids).toEqual(['t8', 't7', 't6', 't2']);
      }

      inbox.deletionWork('a1');
      expect(inbox.workStore.query({ agent_id: 'a1', owner_id: 'u1', action: 'view' })).toEqual({ ok: false, error: 'deleted' });
    } finally {
      inbox.close();
    }
  });

  it('safely prunes global runtime_events respecting replayFrom, cursor maxSeq, pendingPublications, and single_thread isolation', () => {
    const store = new NodeStore(':memory:', 'owner');
    try {
      store.bind({ agentId: 'a1', sessionId: 'g1', ownerId: 'owner', conversationId: 'global:a1', cwd: '/tmp', revision: '1' });
      store.bind({ agentId: 'a2', sessionId: 'st1', ownerId: 'owner', conversationId: 'conv-1', cwd: '/tmp', revision: '1' });
      const mkEvents = (count: number) => Array.from({ length: count }, (_, idx) => ({ seq: idx + 1, type: 'text/delta', time: new Date().toISOString(), data: { turn: 1 } }));
      store.recordEvents('g1', mkEvents(30));
      store.recordEvents('st1', mkEvents(30));

      // Long open turn pinned at replayFrom=5 with throughSeq=28, tail=5 -> deletes ONLY seq < 5 (1..4)!
      expect(store.pruneGlobalRuntimeEvents('g1', 5, 28, 5, false)).toBe(4);
      expect(store.events('g1', 0, 100)[0]?.seq).toBe(5);
      expect(store.cursor('g1')).toBe(30);

      // Unsourced pending publication skips pruning completely.
      expect(store.pruneGlobalRuntimeEvents('g1', 25, 28, 5, true)).toBe(0);
      // Once cleared, prunes up to min(25, 28-5=23, 30) = 23, keeping 23..30 & preserving cursor=30.
      expect(store.pruneGlobalRuntimeEvents('g1', 25, 28, 5, false)).toBe(18);
      expect(store.cursor('g1')).toBe(30);

      // single_thread session is never pruned.
      expect(store.pruneGlobalRuntimeEvents('st1', 25, 28, 5, false)).toBe(0);
      expect(store.events('st1', 0, 100)).toHaveLength(30);
    } finally {
      store.close();
    }
  });

  it('keeps canonical_seq non-negative after rollover/backup-restore and emits seq cursor for combined 1 MiB truncation', () => {
    const nowMs = Date.parse('2026-12-19T00:00:00Z');
    const inbox = new InboxStore(':memory:', () => nowMs);
    try {
      inbox.append({ event_id: 's1:reg', root_agent_id: 'a1', session_id: 's1', type: 'session_registered', observed_at: new Date(nowMs).toISOString(), payload: { scope: 'global_main' } });
      inbox.append({ event_id: 't1:s', root_agent_id: 'a1', session_id: 's1', turn_id: 't1', type: 'turn_started', observed_at: new Date(nowMs + 1000).toISOString(), payload: { origin: 'inbox' } });
      inbox.append({ event_id: 't1:e', root_agent_id: 'a1', session_id: 's1', turn_id: 't1', type: 'turn_end', observed_at: new Date(nowMs + 2000).toISOString(), payload: { status: 'completed' } });
      inbox.rolloverJournal();

      // Pre-rollover turn t1 has seq < new seqBase; querying with a lower im_seq_offset (e.g. backup restore) must NEVER shift seq negative.
      const res = inbox.workStore.query({ agent_id: 'a1', owner_id: 'u1', action: 'view', timeline: 'combined', im_seq_offset: 0 });
      expect(res.ok).toBe(true);
      if (res.ok) {
        const turns = res.data.turns as { seq: number; turn_id: string }[];
        expect(turns.length).toBe(1);
        expect(turns[0]!.seq).toBeGreaterThanOrEqual(1);
      }

      // Add large turns exceeding 1 MiB combined response budget and verify next_cursor/next_turn_seq use numeric seq for timeline=combined.
      const big = 'Z'.repeat(28 * 1024);
      for (let i = 2; i <= 45; i++) {
        inbox.append({ event_id: `t${i}:s`, root_agent_id: 'a1', session_id: 's1', turn_id: `t${i}`, type: 'turn_started', observed_at: new Date(nowMs + i * 1000).toISOString(), payload: { origin: 'inbox', trigger: { kind: 'inbox', detail: big } } });
        inbox.append({ event_id: `t${i}:e`, root_agent_id: 'a1', session_id: 's1', turn_id: `t${i}`, type: 'turn_end', observed_at: new Date(nowMs + i * 1000 + 200).toISOString(), payload: { status: 'completed' } });
      }
      const combined = inbox.workStore.query({ agent_id: 'a1', owner_id: 'u1', action: 'view', view_mode: 'summary', catalog: 'separate', timeline: 'combined', limit: 45 });
      expect(combined.ok).toBe(true);
      if (combined.ok) {
        expect(combined.data.next_cursor).toMatch(/^\d+$/);
        const turns = combined.data.turns as { seq: number }[];
        expect(turns.length).toBeLessThan(45);
        expect(combined.data.next_cursor).toBe(String(turns[turns.length - 1]!.seq));
        expect(typeof combined.data.next_turn_seq).toBe('number');
      }
    } finally {
      inbox.close();
    }
  });

  it('returns the newest 100 turn-less control/cron items in chronological order, prunes old turn-less items, and evicts orphaned reply anchors', () => {
    const nowMs = Date.parse('2026-12-20T00:00:00Z');
    const inbox = new InboxStore(':memory:', () => nowMs);
    try {
      inbox.append({
        event_id: 's1:reg',
        root_agent_id: 'a1',
        session_id: 's1',
        type: 'session_registered',
        observed_at: new Date(nowMs).toISOString(),
        payload: { scope: 'global_main', runtime: 'dsh' },
      });
      for (let i = 1; i <= 6; i++) {
        inbox.append({
          event_id: `t${i}:s`,
          root_agent_id: 'a1',
          session_id: 's1',
          turn_id: `t${i}`,
          type: 'turn_started',
          observed_at: new Date(nowMs + i * 1000).toISOString(),
          payload: { origin: 'inbox' },
        });
        if (i === 1 || i === 6) {
          inbox.append({
            event_id: `t${i}:msg`,
            root_agent_id: 'a1',
            session_id: 's1',
            turn_id: `t${i}`,
            type: 'message_sent',
            observed_at: new Date(nowMs + i * 1000 + 100).toISOString(),
            payload: { call_id: `call-${i}`, message_id: i === 1 ? 'msg-evicted' : 'msg-kept', target: 'chat-1', text: `reply-${i}` },
          });
        }
        inbox.append({
          event_id: `t${i}:e`,
          root_agent_id: 'a1',
          session_id: 's1',
          turn_id: `t${i}`,
          type: 'turn_end',
          observed_at: new Date(nowMs + i * 1000 + 200).toISOString(),
          payload: { status: 'completed' },
        });
      }
      for (let i = 1; i <= 104; i++) {
        inbox.append({
          event_id: `cron:${i}`,
          root_agent_id: 'a1',
          session_id: 's1',
          turn_id: '',
          type: 'cron_trigger',
          observed_at: new Date(nowMs + 10_000 + i * 100).toISOString(),
          payload: { schedule_id: `sched-${i}` },
        });
      }
      inbox.append({
        event_id: 'ctrl:compact-105',
        root_agent_id: 'a1',
        session_id: 's1',
        turn_id: '',
        type: 'control_result',
        observed_at: new Date(nowMs + 25_000).toISOString(),
        payload: { command: '/compact', summary: 'Compacted context' },
      });

      for (const action of ['turns', 'view'] as const) {
        const res = inbox.workStore.query({
          agent_id: 'a1',
          owner_id: 'u1',
          action,
          ...(action === 'turns' ? { session_id: 's1' } : {}),
        });
        expect(res.ok).toBe(true);
        if (res.ok) {
          const controls = res.data.control_items as Array<{ item_id: string; seq: number; kind: string }>;
          expect(controls).toHaveLength(100);
          expect(controls[0]?.item_id).toBe('cron:6');
          expect(controls.at(-1)).toMatchObject({ item_id: 'ctrl:compact-105', kind: 'control_result' });
          for (let idx = 1; idx < controls.length; idx++) {
            expect(controls[idx]!.seq).toBeGreaterThan(controls[idx - 1]!.seq);
          }
        }
      }

      inbox.pruneWorkStorage({ maxTurnsPerAgent: 3 });

      const afterPrune = inbox.workStore.query({ agent_id: 'a1', owner_id: 'u1', action: 'view', message_id: 'msg-evicted' });
      expect(afterPrune.ok).toBe(true);
      if (afterPrune.ok) {
        const controls = afterPrune.data.control_items as Array<{ item_id: string }>;
        expect(controls.map(item => item.item_id)).toEqual([
          'cron:103',
          'cron:104',
          'ctrl:compact-105',
        ]);
        expect(afterPrune.data.focus).toBeNull();
      }

      const keptFocus = inbox.workStore.query({ agent_id: 'a1', owner_id: 'u1', action: 'view', message_id: 'msg-kept' });
      expect(keptFocus.ok).toBe(true);
      if (keptFocus.ok) {
        expect((keptFocus.data.focus as { turn?: { turn_id: string }; turn_id?: string } | null)?.turn?.turn_id ?? (keptFocus.data.focus as { turn_id?: string } | null)?.turn_id).toBe('t6');
      }
    } finally {
      inbox.close();
    }
  });

  it('evicts orphan unknown dreaming turns, guarantees newest global_main floor under active worker bloat, and self-heals orphans on reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-work-prune-orphan-'));
    const dbPath = join(dir, 'global.sqlite3');
    const nowMs = Date.parse('2026-12-25T08:00:00Z');
    const inbox = new InboxStore(dbPath, () => nowMs);
    let inboxOpen = true;
    try {
      inbox.append({
        event_id: 's-main:reg',
        root_agent_id: 'a1',
        session_id: 's-main',
        type: 'session_registered',
        observed_at: new Date(nowMs).toISOString(),
        payload: { scope: 'global_main', runtime: 'dsh' },
      });
      inbox.append({
        event_id: 'w-active:state',
        root_agent_id: 'a1',
        session_id: 'w-active',
        type: 'worker_state',
        observed_at: new Date(nowMs).toISOString(),
        payload: {
          parent_session_id: 's-main',
          call_id: 'call-w-active',
          title: 'Active worker',
          runtime: 'dsh',
          status: 'running',
        },
      });
      inbox.append({
        event_id: 'w-known:state',
        root_agent_id: 'a1',
        session_id: 'w-known',
        type: 'worker_state',
        observed_at: new Date(nowMs).toISOString(),
        payload: {
          parent_session_id: 's-main',
          call_id: 'call-w-known',
          title: 'Known worker',
          runtime: 'dsh',
          status: 'running',
        },
      });

      // Seed 25 completed global_main turns.
      for (let i = 1; i <= 25; i++) {
        inbox.append({
          event_id: `main-${i}:start`,
          root_agent_id: 'a1',
          session_id: 's-main',
          turn_id: `m-${i}`,
          type: 'turn_started',
          observed_at: new Date(nowMs + i * 1000).toISOString(),
          payload: { origin: 'inbox', started_at: new Date(nowMs + i * 1000).toISOString() },
        });
        inbox.append({
          event_id: `main-${i}:end`,
          root_agent_id: 'a1',
          session_id: 's-main',
          turn_id: `m-${i}`,
          type: 'turn_end',
          observed_at: new Date(nowMs + i * 1000 + 200).toISOString(),
          payload: { status: 'completed', finished_at: new Date(nowMs + i * 1000 + 200).toISOString() },
        });
      }

      // Seed 1 active running worker whose payload alone exceeds maxBytesPerAgent (40 KiB).
      inbox.append({
        event_id: 'w-active:start',
        root_agent_id: 'a1',
        session_id: 'w-active',
        turn_id: 'wt-1',
        type: 'turn_started',
        observed_at: new Date(nowMs + 30_000).toISOString(),
        payload: { origin: 'subagent', started_at: new Date(nowMs + 30_000).toISOString() },
      });
      for (let k = 1; k <= 3; k++) {
        inbox.append({
          event_id: `w-active:tool-${k}`,
          root_agent_id: 'a1',
          session_id: 'w-active',
          turn_id: 'wt-1',
          type: 'tool_end',
          observed_at: new Date(nowMs + 30_000 + k * 100).toISOString(),
          payload: {
            call_id: `wc-${k}`,
            tool_name: 'bash',
            presentation: { summary: `worker-${k}`, detail: { stdout: 'W'.repeat(20_000) } },
          },
        });
      }

      // Seed 10 orphan status='unknown' dreaming turns (no node_work_sessions row, no timestamps) totaling > 200 KiB.
      for (let d = 1; d <= 10; d++) {
        inbox.append({
          event_id: `dreaming:orphan-${d}:runtime:1`,
          root_agent_id: 'a1',
          session_id: `dreaming-orphan-${d}`,
          turn_id: `orphan-${d}`,
          type: 'tool_end',
          observed_at: new Date(nowMs + 40_000 + d * 100).toISOString(),
          payload: {
            call_id: `dc-${d}`,
            tool_name: 'read',
            presentation: { summary: `orphan-${d}`, detail: { stdout: 'D'.repeat(22_000) } },
          },
        });
      }

      // Seed 1 non-orphan status='unknown' turn (has a registered session row) to verify it is evicted before main turns.
      inbox.append({
        event_id: 'w-known:late-tool',
        root_agent_id: 'a1',
        session_id: 'w-known',
        turn_id: 'wk-unknown',
        type: 'tool_end',
        observed_at: new Date(nowMs + 50_000).toISOString(),
        payload: {
          call_id: 'wkc-1',
          tool_name: 'read',
          presentation: { summary: 'unknown', detail: { stdout: 'U'.repeat(2_000) } },
        },
      });

      const stats = inbox.pruneWorkStorage({ maxTurnsPerAgent: 50, maxBytesPerAgent: 40_000 });
      expect(stats.prunedTurns).toBeGreaterThanOrEqual(11);

      // Active worker turn survives.
      expect(inbox.workStore.hasTurn('w-active', 'wt-1')).toBe(true);
      // All 10 orphan unknown dreaming turns and non-orphan unknown turn are evicted.
      for (let d = 1; d <= 10; d++) {
        expect(inbox.workStore.hasTurn(`dreaming-orphan-${d}`, `orphan-${d}`)).toBe(false);
      }
      expect(inbox.workStore.hasTurn('w-known', 'wk-unknown')).toBe(false);

      // Guaranteed 20 newest completed global_main turns survive despite active worker exceeding 40 KiB!
      const view = inbox.workStore.query({
        agent_id: 'a1',
        owner_id: 'u1',
        action: 'view',
        timeline: 'combined',
        view_mode: 'summary',
        limit: 30,
      });
      expect(view.ok).toBe(true);
      if (view.ok) {
        const ids = (view.data.turns as { turn_id: string }[]).map(t => t.turn_id);
        expect(ids).toHaveLength(20);
        expect(ids[0]).toBe('m-25');
        expect(ids.at(-1)).toBe('m-6');
      }

      // Re-inject legacy orphan unknown turns (both session-less and maintenance_kind='dreaming' linked) + reply anchor
      // and verify startup self-heal cleans them immediately on reopen.
      inbox.append({
        event_id: 'knowledge-run:linked-zombie:maintenance-v1',
        root_agent_id: 'a1',
        session_id: 's-main',
        type: 'session_linked',
        observed_at: new Date(nowMs + 59_000).toISOString(),
        payload: {
          parent_session_id: 's-main',
          child_session_id: 'dreaming-linked-zombie',
          maintenance_kind: 'dreaming',
          maintenance_stage: 'consolidate',
          title: 'Dreaming · 整合长期记忆',
        },
      });
      inbox.append({
        event_id: 'dreaming:linked-zombie:runtime:1',
        root_agent_id: 'a1',
        session_id: 'dreaming-linked-zombie',
        turn_id: 'linked-zombie',
        type: 'tool_end',
        observed_at: new Date(nowMs + 59_500).toISOString(),
        payload: {
          call_id: 'dc-linked',
          tool_name: 'read',
          presentation: { summary: 'linked zombie', detail: { stdout: 'L'.repeat(4_000) } },
        },
      });
      // Even under ample budget, prune() unconditionally evicts revived Dreaming unknown fragments while keeping normal non-orphan unknown turns.
      inbox.append({
        event_id: 'w-known:ample-unknown',
        root_agent_id: 'a1',
        session_id: 'w-known',
        turn_id: 'wk-ample',
        type: 'tool_end',
        observed_at: new Date(nowMs + 59_600).toISOString(),
        payload: { call_id: 'wkc-ample', tool_name: 'read', presentation: { summary: 'ok' } },
      });
      inbox.pruneWorkStorage({ maxTurnsPerAgent: 100, maxBytesPerAgent: 10 * 1024 * 1024 });
      expect(inbox.workStore.hasTurn('dreaming-linked-zombie', 'linked-zombie')).toBe(false);
      expect(inbox.workStore.hasTurn('w-known', 'wk-ample')).toBe(true);

      // Re-inject both session-less and linked-dreaming zombies + an orphan reply anchor before reopen.
      inbox.append({
        event_id: 'dreaming:linked-zombie:runtime:2',
        root_agent_id: 'a1',
        session_id: 'dreaming-linked-zombie',
        turn_id: 'linked-zombie',
        type: 'tool_end',
        observed_at: new Date(nowMs + 59_800).toISOString(),
        payload: { call_id: 'dc-linked-2', tool_name: 'read', presentation: { summary: 'linked zombie 2' } },
      });
      for (let d = 11; d <= 13; d++) {
        inbox.append({
          event_id: `dreaming:orphan-${d}:runtime:1`,
          root_agent_id: 'a1',
          session_id: `dreaming-orphan-${d}`,
          turn_id: `orphan-${d}`,
          type: 'tool_end',
          observed_at: new Date(nowMs + 60_000 + d * 100).toISOString(),
          payload: { call_id: `dc-${d}`, tool_name: 'read', output: 'O'.repeat(8_000) },
        });
      }
      inbox.append({
        event_id: 'dreaming:orphan-11:reply-anchor',
        root_agent_id: 'a1',
        session_id: 'dreaming-orphan-11',
        turn_id: 'orphan-11',
        type: 'message_sent',
        observed_at: new Date(nowMs + 61_000).toISOString(),
        payload: { call_id: 'dc-anchor', message_id: 'msg-orphan-anchor', target: 'chat-1', text: 'x' },
      });
      expect(inbox.workStore.hasTurn('dreaming-orphan-11', 'orphan-11')).toBe(true);
      expect(inbox.workStore.hasTurn('dreaming-linked-zombie', 'linked-zombie')).toBe(true);
      inbox.close();
      inboxOpen = false;

      const reopened = new InboxStore(dbPath, () => nowMs);
      try {
        for (let d = 11; d <= 13; d++) {
          expect(reopened.workStore.hasTurn(`dreaming-orphan-${d}`, `orphan-${d}`)).toBe(false);
          expect(
            reopened.workStore.query({
              agent_id: 'a1',
              owner_id: 'u1',
              action: 'item',
              session_id: `dreaming-orphan-${d}`,
              turn_id: `orphan-${d}`,
              item_id: `tool:dc-${d}`,
            }),
          ).toEqual({ ok: false, error: 'not_found' });
        }
        expect(reopened.workStore.hasTurn('dreaming-linked-zombie', 'linked-zombie')).toBe(false);
        expect(
          reopened.workStore.query({ agent_id: 'a1', owner_id: 'u1', action: 'focus', message_id: 'msg-orphan-anchor' }),
        ).toEqual({ ok: true, data: { focus: null } });
        expect(reopened.workStore.hasTurn('w-active', 'wt-1')).toBe(true);
        expect(reopened.workStore.hasTurn('s-main', 'm-25')).toBe(true);
        expect(reopened.workStore.hasTurn('w-known', 'wk-ample')).toBe(true);

        // Verify minMainTurnsPerAgent=0 disables the main floor when active bytes exceed maxBytesPerAgent.
        reopened.pruneWorkStorage({ maxTurnsPerAgent: 50, maxBytesPerAgent: 40_000, minMainTurnsPerAgent: 0 });
        expect(reopened.workStore.hasTurn('w-active', 'wt-1')).toBe(true);
        expect(reopened.workStore.hasTurn('s-main', 'm-25')).toBe(false);

        // Verify a single huge completed global_main turn exceeding maxBytesPerAgent still keeps at least the newest 1 main turn.
        reopened.append({
          event_id: 'main-huge:start',
          root_agent_id: 'a1',
          session_id: 's-main',
          turn_id: 'm-huge',
          type: 'turn_started',
          observed_at: new Date(nowMs + 70_000).toISOString(),
          payload: { origin: 'inbox', started_at: new Date(nowMs + 70_000).toISOString() },
        });
        reopened.append({
          event_id: 'main-huge:tool',
          root_agent_id: 'a1',
          session_id: 's-main',
          turn_id: 'm-huge',
          type: 'tool_end',
          observed_at: new Date(nowMs + 70_100).toISOString(),
          payload: { call_id: 'mh-1', tool_name: 'bash', presentation: { summary: 'huge', detail: { stdout: 'H'.repeat(25_000) } } },
        });
        reopened.append({
          event_id: 'main-huge:end',
          root_agent_id: 'a1',
          session_id: 's-main',
          turn_id: 'm-huge',
          type: 'turn_end',
          observed_at: new Date(nowMs + 70_200).toISOString(),
          payload: { status: 'completed', finished_at: new Date(nowMs + 70_200).toISOString() },
        });
        reopened.pruneWorkStorage({ maxTurnsPerAgent: 50, maxBytesPerAgent: 10_000, minMainTurnsPerAgent: 20 });
        expect(reopened.workStore.hasTurn('s-main', 'm-huge')).toBe(true);
      } finally {
        reopened.close();
      }
    } finally {
      if (inboxOpen) inbox.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
