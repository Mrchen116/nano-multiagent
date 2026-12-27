import net from 'node:net';
import { createInterface } from 'node:readline';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TrajectoryValueDecoder, type WorkJournalEvent } from '@nano/product-contracts';
import { LocalNodeBridge } from '../src/local-bridge.js';
import { LocalWorkHub, type LocalWorkEventPayload } from '../src/local-work-hub.js';
import { projectLocalWork, stitchLocalLongTurnItems } from '../src/local-work-projection.js';
import { InboxStore } from '@nano/personal-assistant';

function sampleEvents(): WorkJournalEvent[] {
  const bigOutput = 'L'.repeat(6_000);
  return [
    {
      seq: 1,
      event_id: 's-reg',
      root_agent_id: 'pa-1',
      session_id: 'main-1',
      type: 'session_registered',
      observed_at: '2026-12-19T00:00:00Z',
      payload: { scope: 'global_main', runtime: 'claude' },
    },
    {
      seq: 2,
      event_id: 't1-start',
      root_agent_id: 'pa-1',
      session_id: 'main-1',
      turn_id: 't1',
      type: 'turn_started',
      observed_at: '2026-12-19T00:00:01Z',
      payload: { origin: 'system', trigger: { kind: 'inbox' }, model: 'claude-sonnet' },
    },
    {
      seq: 3,
      event_id: 't1-tool-start',
      root_agent_id: 'pa-1',
      session_id: 'main-1',
      turn_id: 't1',
      type: 'tool_start',
      observed_at: '2026-12-19T00:00:02Z',
      payload: { call_id: 'c1', tool_name: 'bash', arguments: { command: 'pnpm test' } },
    },
    {
      seq: 4,
      event_id: 't1-tool-end',
      root_agent_id: 'pa-1',
      session_id: 'main-1',
      turn_id: 't1',
      type: 'tool_end',
      observed_at: '2026-12-19T00:00:03Z',
      payload: {
        call_id: 'c1',
        tool_name: 'bash',
        duration_ms: 950,
        presentation: { summary: 'tests ok', detail: { stdout: bigOutput } },
      },
    },
    {
      seq: 5,
      event_id: 't1-msg',
      root_agent_id: 'pa-1',
      session_id: 'main-1',
      turn_id: 't1',
      type: 'message',
      observed_at: '2026-12-19T00:00:04Z',
      payload: { message_id: 'm1', role: 'assistant', reasoning_content: 'Verify output', text: 'All tests passed.' },
    },
    {
      seq: 6,
      event_id: 't1-end',
      root_agent_id: 'pa-1',
      session_id: 'main-1',
      turn_id: 't1',
      type: 'turn_end',
      observed_at: '2026-12-19T00:00:05Z',
      payload: { status: 'completed', elapsed_ms: 4000, usage: { context_used: 1200, output: 200, total_tokens: 1400 } },
    },
  ];
}

describe('LocalWorkProjection & LocalWorkHub', () => {
  it('projects turns, defers >4KiB tool details, and returns full item on getItem', () => {
    const projected = projectLocalWork(sampleEvents(), {
      rootAgentId: 'pa-1',
      mainRuntime: 'claude',
      lifecycleDisabled: false,
      health: { state: 'healthy' },
    });
    const view = projected.buildView(20);
    expect(view.main_session_id).toBe('main-1');
    expect(view.main_runtime).toBe('claude');
    expect(view.turns).toHaveLength(1);
    const toolItem = view.turns[0]!.items.find(i => i.kind === 'tool');
    expect(toolItem?.detail_deferred).toBe(true);
    const full = projected.getItem('main-1', 't1', 'tool:c1');
    expect(full?.detail_deferred).toBeUndefined();
    expect((full?.payload.detail as { stdout: string }).stdout).toHaveLength(6_000);
  });

  it('preserves main session and >4KiB reasoning preview when session_registered falls outside tail window', () => {
    const longReasoning = 'R'.repeat(5_500);
    // Tail-only events without session_registered still resolve main session via fallbackMainSessionId
    const tailOnly: WorkJournalEvent[] = [
      {
        seq: 4001,
        event_id: 't99-start',
        root_agent_id: 'pa-1',
        session_id: 'main-old',
        turn_id: 't99',
        type: 'turn_started',
        observed_at: '2026-12-19T01:00:00Z',
        payload: { origin: 'system', trigger: { kind: 'inbox' } },
      },
      {
        seq: 4002,
        event_id: 't99-msg',
        root_agent_id: 'pa-1',
        session_id: 'main-old',
        turn_id: 't99',
        type: 'message',
        observed_at: '2026-12-19T01:00:01Z',
        payload: { message_id: 'm99', role: 'assistant', reasoning_content: longReasoning, text: '' },
      },
    ];
    const projected = projectLocalWork(tailOnly, {
      rootAgentId: 'pa-1',
      mainRuntime: 'claude',
      fallbackMainSessionId: 'main-old',
    });
    const view = projected.buildView(20);
    expect(view.main_session_id).toBe('main-old');
    expect(view.turns).toHaveLength(1);
    const msgItem = view.turns[0]!.items[0]!;
    expect(msgItem.detail_deferred).toBe(true);
    expect(String(msgItem.payload.reasoning_content)).toHaveLength(320);
    const full = projected.getItem('main-old', 't99', msgItem.item_id);
    expect(String(full?.payload.reasoning_content)).toHaveLength(5_500);
  });

  it('coalesces stream deltas and broadcasts deletion revocations', async () => {
    const hub = new LocalWorkHub();
    const received: LocalWorkEventPayload[] = [];
    hub.subscribe('obs-1', 'pa-1', ev => received.push(ev));

    hub.publishStreamFrame('pa-1', 'main-1', { type: 'start', turn: 1 });
    hub.publishStreamFrame('pa-1', 'main-1', { type: 'chunk', chunk: { type: 'text-delta', text: 'Hel' } });
    hub.publishStreamFrame('pa-1', 'main-1', { type: 'chunk', chunk: { type: 'text-delta', text: 'lo' } });
    hub.publishStreamFrame('pa-1', 'main-1', { type: 'end', turn: 1 });
    hub.revokeAgent('pa-1', 'deleted');

    expect(received.map(e => (e.kind === 'stream' ? `${e.phase}:${e.text ?? ''}` : e.kind))).toEqual([
      'start:',
      'text_delta:Hello',
      'end:',
      'revoked',
    ]);
    expect(hub.hasSubscribers('pa-1')).toBe(false);
    hub.close();
  });
});

describe('LocalNodeBridge work IPC', () => {
  it('enforces owner_id, streams work_ready + live work_event + work_result, and unsubscribes on close', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-work-bridge-'));
    const hub = new LocalWorkHub();
    const projected = projectLocalWork(sampleEvents(), { rootAgentId: 'pa-1', mainRuntime: 'claude' });
    const bridge = new LocalNodeBridge({
      configPath: join(dir, 'config.yaml'),
      nodeId: 'node-local-1',
      ownerId: () => 'owner-alice',
      nodeEpoch: () => 3,
      ready: () => true,
      connected: () => true,
      bindings: () => [],
      runtime: { request: async () => ({}) },
      work: {
        check: (agentId, ownerId) => ({
          available: ownerId === 'owner-alice' && agentId === 'pa-1',
          node_id: 'node-local-1',
          main_session_id: 'main-1',
        }),
        snapshot: () => projected.buildView(20),
        turns: (_a, _o, p) => projected.buildTurnsPage(p.sessionId, { beforeTurn: p.beforeTurn, limit: p.limit }),
        item: (_a, _o, p) => projected.getItem(p.sessionId, p.turnId, p.itemId),
        subscribe: (observerId, agentId, send) => hub.subscribe(observerId, agentId, send),
      },
    });

    await bridge.start();
    try {
      const socket = net.connect(bridge.address);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
      });
      const decoder = new TrajectoryValueDecoder();
      const frames: Record<string, unknown>[] = [];
      let notify: (() => void) | undefined;
      const rl = createInterface({ input: socket, crlfDelay: Infinity });
      rl.on('line', line => {
        const raw = JSON.parse(line) as Record<string, unknown>;
        if (raw.type === 'trajectory-fragment') {
          const full = decoder.push(raw as never) as Record<string, unknown> | undefined;
          if (full) {
            frames.push(full);
            notify?.();
          }
        } else {
          frames.push(raw);
          notify?.();
        }
      });
      const waitFor = async (pred: (f: Record<string, unknown>) => boolean) => {
        for (;;) {
          const hit = frames.find(pred);
          if (hit) return hit;
          await new Promise<void>(r => { notify = r; });
        }
      };

      // Foreign owner rejected
      socket.write(JSON.stringify({ id: 'chk-bad', method: 'local.work.check', agentId: 'pa-1', ownerId: 'owner-bob' }) + '\n');
      const bad = await waitFor(f => f.id === 'chk-bad');
      expect(bad).toMatchObject({ ok: false, code: 'foreign_owner' });

      // Valid owner check
      socket.write(JSON.stringify({ id: 'chk-ok', method: 'local.work.check', agentId: 'pa-1', ownerId: 'owner-alice' }) + '\n');
      const ok = await waitFor(f => f.id === 'chk-ok');
      expect(ok).toMatchObject({ type: 'work_check', ok: true, result: { available: true, node_id: 'node-local-1' } });

      // Prepare + snapshot
      socket.write(JSON.stringify({ id: 'prep', method: 'local.work.prepare', observerId: 'obs-w1', agentId: 'pa-1', ownerId: 'owner-alice' }) + '\n');
      const ready = await waitFor(f => f.type === 'work_ready');
      expect((ready.snapshot as { main_session_id: string }).main_session_id).toBe('main-1');
      expect(hub.hasSubscribers('pa-1')).toBe(true);

      // Live stream push
      hub.publishStreamFrame('pa-1', 'main-1', { type: 'start', turn: 2 });
      const liveEv = await waitFor(f => f.type === 'work_event');
      expect(liveEv.event).toMatchObject({ kind: 'stream', phase: 'start', session_id: 'main-1' });

      // Live health push
      hub.publishHealth('pa-1', { state: 'degraded', failure_category: 'network_error', last_failure_at: '2026-12-25T07:31:50.887Z' });
      const degradedEv = await waitFor(f => f.type === 'work_event' && (f.event as { kind?: string }).kind === 'health');
      expect(degradedEv.event).toMatchObject({ kind: 'health', health: { state: 'degraded', failure_category: 'network_error' } });

      hub.publishHealth('pa-1', { state: 'healthy' });
      const healthyEv = await waitFor(
        f => f.type === 'work_event' && (f.event as { kind?: string; health?: { state?: string } }).kind === 'health' && (f.event as { health?: { state?: string } }).health?.state === 'healthy',
      );
      expect(healthyEv.event).toMatchObject({ kind: 'health', health: { state: 'healthy' } });

      // On-demand full item fetch
      socket.write(
        JSON.stringify({
          method: 'local.work.request',
          observerId: 'obs-w1',
          requestId: 'req-item-1',
          action: 'item',
          sessionId: 'main-1',
          turnId: 't1',
          itemId: 'tool:c1',
        }) + '\n',
      );
      const itemRes = await waitFor(f => f.type === 'work_result' && f.requestId === 'req-item-1');
      expect(((itemRes.value as { payload: { detail: { stdout: string } } }).payload.detail.stdout)).toHaveLength(6_000);

      socket.destroy();
      await new Promise(resolve => setTimeout(resolve, 40));
      expect(hub.hasSubscribers('pa-1')).toBe(false);
    } finally {
      hub.close();
      await bridge.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('stitches >40 turn items locally (including final reply) with >4KiB tool output preview deferral', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-work-long-turn-'));
    const inbox = new InboxStore(join(dir, 'global.sqlite3'));
    try {
      const baseMs = Date.now() - 60_000;
      const ts = (s: number) => new Date(baseMs + s * 1000).toISOString();
      inbox.append({
        root_agent_id: 'pa-1',
        session_id: 'main-1',
        event_id: 'main-1:reg',
        type: 'session_registered',
        observed_at: ts(0),
        payload: { scope: 'global_main', runtime: 'dsh' },
      });
      inbox.append({
        root_agent_id: 'pa-1',
        session_id: 'main-1',
        turn_id: 't-long',
        event_id: 't-long:start',
        type: 'turn_started',
        observed_at: ts(1),
        payload: { origin: 'inbox' },
      });
      for (let i = 1; i <= 45; i += 1) {
        inbox.append({
          root_agent_id: 'pa-1',
          session_id: 'main-1',
          turn_id: 't-long',
          event_id: `step-${i}`,
          type: 'tool_end',
          observed_at: ts(i + 1),
          payload: {
            call_id: `c-${i}`,
            name: 'bash',
            arguments: { command: `echo ${i}` },
            ...(i === 42 ? { presentation: { summary: 'big', detail: { stdout: 'X'.repeat(6_000) } } } : {}),
          },
        });
      }
      inbox.append({
        root_agent_id: 'pa-1',
        session_id: 'main-1',
        turn_id: 't-long',
        event_id: 't-long:final',
        type: 'message',
        observed_at: ts(48),
        payload: { role: 'assistant', text: 'FINAL_LOCAL_REPLY', message_id: 'm-final' },
      });
      inbox.append({
        root_agent_id: 'pa-1',
        session_id: 'main-1',
        turn_id: 't-long',
        event_id: 't-long:end',
        type: 'turn_end',
        observed_at: ts(49),
        payload: { status: 'completed' },
      });

      const raw = inbox.workStore.query({
        agent_id: 'pa-1',
        owner_id: 'owner-alice',
        action: 'view',
        view_mode: 'full',
        catalog: 'inline',
        limit: 20,
      });
      expect(raw.ok).toBe(true);
      const rawTurns = (raw.data as { turns: any[] }).turns;
      expect(rawTurns[0].items).toHaveLength(40);
      expect(rawTurns[0].next_items_cursor).toBeTruthy();

      const stitched = stitchLocalLongTurnItems(inbox.workStore, 'pa-1', 'owner-alice', rawTurns);
      expect(stitched[0].items).toHaveLength(46);
      expect(stitched[0].next_items_cursor).toBeNull();
      expect(stitched[0].items.at(-1)?.payload.text).toBe('FINAL_LOCAL_REPLY');
      const step42 = stitched[0].items.find((item: any) => item.item_id === 'tool:c-42');
      expect(step42?.detail_deferred).toBe(true);
    } finally {
      inbox.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
