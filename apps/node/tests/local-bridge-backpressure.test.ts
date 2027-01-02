import { Duplex } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  TRAJECTORY_MAX_BYTES,
  TrajectoryValueDecoder,
  type WorkJournalEvent,
} from '@nano/product-contracts';
import type { WorkView } from '@nano/product-contracts/im-work-http';
import { createBridgeFrameWriter, LocalNodeBridge } from '../src/local-bridge.js';
import { LocalWorkHub } from '../src/local-work-hub.js';

/** Duplex test double whose `_write` can stall callbacks on demand to simulate a slow IPC peer. */
class ControllableBridgeSocket extends Duplex {
  readonly writtenLines: string[] = [];
  readonly pendingCallbacks: Array<() => void> = [];
  private stallWrites = false;

  setStall(stall: boolean): void {
    this.stallWrites = stall;
  }

  flushPendingWrites(): void {
    while (this.pendingCallbacks.length > 0) {
      this.pendingCallbacks.shift()!();
    }
  }

  sendClientMessage(msg: unknown): void {
    this.push(JSON.stringify(msg) + '\n');
  }

  override _read(): void {}

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.writtenLines.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    if (this.stallWrites) {
      this.pendingCallbacks.push(() => callback());
      return;
    }
    callback();
  }
}

function emptyWorkView(): WorkView {
  return {
    agent_id: 'pa-1',
    main_session_id: 'main-1',
    main_runtime: 'dsh',
    lifecycle_disabled: false,
    record_sync_state: 'current',
    sessions: [],
    turns: [],
    has_more_turns: false,
  } as unknown as WorkView;
}

function makeLargeJournalEvent(seq: number, payloadBytes = 32 * 1024): WorkJournalEvent {
  return {
    seq,
    event_id: `ev-${seq}`,
    root_agent_id: 'pa-1',
    session_id: 'main-1',
    turn_id: `t-${seq}`,
    type: 'message',
    observed_at: '2026-12-28T00:00:00.000Z',
    payload: { message_id: `m-${seq}`, role: 'assistant', text: 'X'.repeat(payloadBytes) },
  };
}

function createWorkBridge(
  hub: LocalWorkHub,
  backpressure?: { maxPendingFrames?: number; maxPendingBytes?: number; softPendingFrames?: number; softPendingBytes?: number },
): LocalNodeBridge {
  return new LocalNodeBridge({
    configPath: '/tmp/unused-backpressure-config.yaml',
    nodeId: 'node-bp-1',
    ownerId: () => 'owner-alice',
    nodeEpoch: () => 1,
    ready: () => true,
    connected: () => true,
    bindings: () => [],
    runtime: { request: async () => ({}) },
    work: {
      check: (agentId, ownerId) => ({
        available: ownerId === 'owner-alice' && agentId === 'pa-1',
        node_id: 'node-bp-1',
        main_session_id: 'main-1',
      }),
      snapshot: () => emptyWorkView(),
      turns: () => null,
      item: () => null,
      subscribe: (observerId, agentId, send) => hub.subscribe(observerId, agentId, send),
    },
    backpressure,
  });
}

describe('LocalNodeBridge bounded FIFO backpressure & atomic chunking (R2-P11)', () => {
  it('disconnects and unsubscribes a slow IPC observer when durable work_event bytes exceed hard ceiling', async () => {
    const hub = new LocalWorkHub();
    const bridge = createWorkBridge(hub, {
      maxPendingFrames: 64,
      maxPendingBytes: 128 * 1024, // 128 KiB ceiling
    });
    const slowSocket = new ControllableBridgeSocket();
    bridge.attachSocket(slowSocket);

    slowSocket.sendClientMessage({
      id: 'prep-slow',
      method: 'local.work.prepare',
      observerId: 'obs-slow',
      agentId: 'pa-1',
      ownerId: 'owner-alice',
    });
    await expect.poll(() => slowSocket.writtenLines.some(l => l.includes('"work_ready"'))).toBe(true);
    expect(hub.hasSubscribers('pa-1')).toBe(true);

    // Stall writes and blast 120 x 32 KiB durable work_events.
    slowSocket.setStall(true);
    for (let i = 1; i <= 120; i++) {
      hub.publishJournalEvent(makeLargeJournalEvent(i, 32 * 1024));
    }

    // Slow observer must be synchronously unsubscribed and destroyed well before all 120 events queue up.
    expect(slowSocket.destroyed).toBe(true);
    expect(hub.hasSubscribers('pa-1')).toBe(false);
    // Only the initial work_ready + the first stalled write should ever have hit socket._write.
    expect(slowSocket.writtenLines.length).toBeLessThanOrEqual(3);

    hub.close();
    await bridge.close();
  });

  it('drops replaceable transient stream/progress frames under soft backpressure while preserving durable events', async () => {
    const hub = new LocalWorkHub();
    const bridge = createWorkBridge(hub, {
      maxPendingFrames: 8,
      softPendingFrames: 2,
      maxPendingBytes: 2 * 1024 * 1024,
      softPendingBytes: 1024 * 1024,
    });
    const socket = new ControllableBridgeSocket();
    bridge.attachSocket(socket);

    socket.sendClientMessage({
      id: 'prep-soft',
      method: 'local.work.prepare',
      observerId: 'obs-soft',
      agentId: 'pa-1',
      ownerId: 'owner-alice',
    });
    await expect.poll(() => socket.writtenLines.some(l => l.includes('"work_ready"'))).toBe(true);

    // Stall writes and enqueue 2 durable events to cross softPendingFrames (= 2).
    socket.setStall(true);
    hub.publishJournalEvent(makeLargeJournalEvent(1, 128));
    hub.publishJournalEvent(makeLargeJournalEvent(2, 128));

    // Transient stream + progress events arriving at soft watermark should be skipped without triggering disconnect.
    for (let i = 0; i < 30; i++) {
      hub.publishStreamFrame('pa-1', 'main-1', { type: 'start', turn: i });
      hub.publishProgress('pa-1', { phase: 'working', summary: `step-${i}` } as never);
    }
    // A durable health event still enqueues cleanly under hard limit.
    hub.publishHealth('pa-1', { state: 'degraded', failure_category: 'network_error', last_failure_at: '2026-12-28T00:00:00Z' });

    expect(socket.destroyed).toBe(false);
    expect(hub.hasSubscribers('pa-1')).toBe(true);

    // Release the stalled consumer and verify durable events arrived while transient ones were dropped.
    socket.setStall(false);
    socket.flushPendingWrites();
    await expect.poll(() => socket.writtenLines.some(l => l.includes('"health"'))).toBe(true);

    const workEvents = socket.writtenLines
      .map(line => JSON.parse(line) as { type?: string; event?: { kind?: string } })
      .filter(frame => frame.type === 'work_event');
    expect(workEvents.filter(e => e.event?.kind === 'journal')).toHaveLength(2);
    expect(workEvents.filter(e => e.event?.kind === 'health')).toHaveLength(1);
    expect(workEvents.filter(e => e.event?.kind === 'stream' || e.event?.kind === 'progress')).toHaveLength(0);

    hub.close();
    await bridge.close();
  });

  it('isolates a healthy observer on the same LocalWorkHub when a peer observer stalls and is evicted', async () => {
    const hub = new LocalWorkHub();
    const bridge = createWorkBridge(hub, {
      maxPendingFrames: 16,
      maxPendingBytes: 128 * 1024,
    });
    const slowSocket = new ControllableBridgeSocket();
    const healthySocket = new ControllableBridgeSocket();
    bridge.attachSocket(slowSocket);
    bridge.attachSocket(healthySocket);

    slowSocket.sendClientMessage({
      id: 'p1',
      method: 'local.work.prepare',
      observerId: 'obs-slow',
      agentId: 'pa-1',
      ownerId: 'owner-alice',
    });
    healthySocket.sendClientMessage({
      id: 'p2',
      method: 'local.work.prepare',
      observerId: 'obs-healthy',
      agentId: 'pa-1',
      ownerId: 'owner-alice',
    });
    await expect.poll(() => slowSocket.writtenLines.some(l => l.includes('"work_ready"'))).toBe(true);
    await expect.poll(() => healthySocket.writtenLines.some(l => l.includes('"work_ready"'))).toBe(true);

    slowSocket.setStall(true);
    const totalEvents = 100;
    for (let i = 1; i <= totalEvents; i++) {
      hub.publishJournalEvent(makeLargeJournalEvent(i, 32 * 1024));
      // Yield a tick so the healthy socket's write callback completes while the stalled socket stays blocked.
      await new Promise<void>(resolve => process.nextTick(resolve));
    }

    // Slow observer is destroyed; healthy observer stays subscribed and receives every single event intact.
    expect(slowSocket.destroyed).toBe(true);
    expect(healthySocket.destroyed).toBe(false);
    expect(hub.hasSubscribers('pa-1')).toBe(true);

    await expect.poll(() => {
      const received = healthySocket.writtenLines.filter(l => l.includes('"work_event"'));
      return received.length;
    }).toBe(totalEvents);

    const seqs = healthySocket.writtenLines
      .map(l => JSON.parse(l) as { type?: string; event?: { kind?: string; events?: { seq: number }[] } })
      .filter(f => f.type === 'work_event' && f.event?.kind === 'journal')
      .map(f => f.event!.events![0]!.seq);
    expect(seqs[0]).toBe(1);
    expect(seqs.at(-1)).toBe(totalEvents);
    expect(seqs).toHaveLength(totalEvents);

    hub.close();
    await bridge.close();
  });

  it('serializes concurrent sendChunked large frames atomically without trajectory-fragment interleaving', async () => {
    const socket = new ControllableBridgeSocket();
    const writer = createBridgeFrameWriter(socket, {
      maxPendingFrames: 64,
      maxPendingBytes: 16 * 1024 * 1024,
    });

    // Each payload exceeds TRAJECTORY_MAX_BYTES (1 MiB) so both split into multiple trajectory-fragment chunks.
    const bigA = {
      type: 'result',
      observerId: 'obs-1',
      requestId: 'req-A',
      value: { text: 'A'.repeat(TRAJECTORY_MAX_BYTES + 256 * 1024) },
    };
    const bigB = {
      type: 'result',
      observerId: 'obs-1',
      requestId: 'req-B',
      value: { text: 'B'.repeat(TRAJECTORY_MAX_BYTES + 256 * 1024) },
    };

    // Invoke concurrently while socket is briefly stalled to maximize overlap pressure.
    socket.setStall(true);
    const pA = writer.sendChunked(bigA);
    const pB = writer.sendChunked(bigB);
    expect(writer.pendingFrames()).toBe(2);

    socket.setStall(false);
    socket.flushPendingWrites();
    await Promise.all([pA, pB]);
    expect(writer.pendingFrames()).toBe(0);
    expect(writer.pendingBytes()).toBe(0);

    const parsed = socket.writtenLines.map(line => JSON.parse(line) as { type: string; transferId?: string; index?: number; final?: boolean });
    expect(parsed.every(f => f.type === 'trajectory-fragment')).toBe(true);

    // Transfer IDs must appear in contiguous non-interleaved blocks (all A chunks, then all B chunks).
    const transitions: string[] = [];
    for (const frag of parsed) {
      if (transitions.at(-1) !== frag.transferId) {
        transitions.push(frag.transferId!);
      }
    }
    expect(transitions).toHaveLength(2);

    const decoder = new TrajectoryValueDecoder();
    const decoded: { requestId: string; value: { text: string } }[] = [];
    for (const frag of parsed) {
      const assembled = decoder.push(frag) as { requestId: string; value: { text: string } } | undefined;
      if (assembled) decoded.push(assembled);
    }
    decoder.finish();
    expect(decoded.map(d => d.requestId)).toEqual(['req-A', 'req-B']);
    expect(decoded[0]!.value.text.length).toBe(bigA.value.text.length);
    expect(decoded[1]!.value.text.length).toBe(bigB.value.text.length);
  });
});
