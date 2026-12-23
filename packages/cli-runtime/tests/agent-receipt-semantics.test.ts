import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration, RuntimeWorkerDetail } from '@nano/product-contracts';
import { HostEventLedger } from '../src/ledger/event-ledger.js';
import { SecretRedactionCore } from '../src/credentials/redaction-core.js';
import { HostMcpGateway, type HostMcpGatewayOptions } from '../src/mcp/host-gateway.js';
import {
  formatThreadDeliveryWithImages,
  isValidCliModelOutputDetail,
  ThreadConsumptionTracker,
} from '../src/runtime/thread-consumption.js';
import { LocalCliWorkers } from '../src/runtime/cli-workers.js';
import { CliMainRuntime } from '../src/runtime/cli-main-runtime.js';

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

describe('Agent receipt semantics (cli-runtime)', () => {
  it('HostEventLedger persists pending_inbox_delivered across restarts and sets lookupInput providerDelivered strictly from model output', () => {
    const home = makeTempDir('nano-ledger-receipts-');
    let ledger = new HostEventLedger(home);
    try {
      ledger.recordInboxDelivered('s1', ['wake-1', 'wake-2']);
      expect(ledger.hasPendingInboxDelivered('s1')).toBe(true);
      expect(ledger.workRootPage('s1', -1).inboxDelivered).toEqual(['wake-1', 'wake-2']);
      expect(ledger.workRootPage('s1', -1, 1).inboxDelivered).toBeUndefined();

      // Reopen SQLite ledger to verify restart durability.
      ledger.close();
      ledger = new HostEventLedger(home);
      expect(ledger.hasPendingInboxDelivered('s1')).toBe(true);
      expect(ledger.workRootPage('s1', -1).inboxDelivered).toEqual(['wake-1', 'wake-2']);

      ledger.confirmInboxDelivered('s1', ['wake-1']);
      ledger.close();
      ledger = new HostEventLedger(home);
      expect(ledger.workRootPage('s1', -1).inboxDelivered).toEqual(['wake-2']);

      ledger.confirmInboxDelivered('s1', ['wake-2']);
      expect(ledger.hasPendingInboxDelivered('s1')).toBe(false);
      expect(ledger.workRootPage('s1', -1).inboxDelivered).toBeUndefined();

      // lookupInput providerDelivered semantics:
      const ev1 = ledger.appendEvent('s1', 1, 'user/message', { id: 'in-1', source: { kind: 'human' }, content: [] });
      ledger.recordInput({ inputId: 'in-1', sessionId: 's1', seq: ev1.seq, turn: 1, content: [] });

      // Before model output (!endRow): explicit providerDelivered: false (NOT undefined!).
      expect(ledger.lookupInput('s1', 'in-1')).toMatchObject({
        accepted: true,
        pending: true,
        providerDelivered: false,
      });

      // Turn fails before any model output -> providerDelivered remains false.
      ledger.appendEvent('s1', 1, 'turn/end', { turn: 1, reason: { kind: 'error', message: 'boom' } });
      expect(ledger.lookupInput('s1', 'in-1')).toMatchObject({
        accepted: true,
        pending: false,
        terminal: { kind: 'error' },
        providerDelivered: false,
      });

      // Turn 2: model output recorded while still open (!endRow) -> providerDelivered: true!
      const ev2 = ledger.appendEvent('s1', 2, 'user/message', { id: 'in-2', source: { kind: 'human' }, content: [] });
      ledger.recordInput({ inputId: 'in-2', sessionId: 's1', seq: ev2.seq, turn: 2, content: [] });
      expect(ledger.lookupInput('s1', 'in-2').providerDelivered).toBe(false);

      ledger.recordTurnModelOutput('s1', 2);
      expect(ledger.lookupInput('s1', 'in-2')).toMatchObject({
        accepted: true,
        pending: true,
        providerDelivered: true,
      });

      // Even if turn 2 later errors after model output -> providerDelivered remains true.
      ledger.appendEvent('s1', 2, 'turn/end', { turn: 2, reason: { kind: 'error', message: 'late err' } });
      expect(ledger.lookupInput('s1', 'in-2')).toMatchObject({
        accepted: true,
        pending: false,
        terminal: { kind: 'error' },
        providerDelivered: true,
      });

      // Turn 3: completed without explicit recordTurnModelOutput -> providerDelivered: true.
      const ev3 = ledger.appendEvent('s1', 3, 'user/message', { id: 'in-3', source: { kind: 'human' }, content: [] });
      ledger.recordInput({ inputId: 'in-3', sessionId: 's1', seq: ev3.seq, turn: 3, content: [] });
      ledger.appendEvent('s1', 3, 'turn/end', { turn: 3, reason: { kind: 'completed' } });
      expect(ledger.lookupInput('s1', 'in-3').providerDelivered).toBe(true);
    } finally {
      ledger.close();
    }
  });

  it('ThreadConsumptionTracker, isValidCliModelOutputDetail, and formatThreadDeliveryWithImages behave strictly', () => {
    const tracker = new ThreadConsumptionTracker();
    tracker.recordPending('w1', 'm1');
    tracker.recordPending('w1', 'm2');
    tracker.removePending('w1', 'm2');
    expect(tracker.takePending('w1')).toEqual(['m1']);
    expect(tracker.takePending('w1')).toEqual([]);

    tracker.recordPending('w1', 'm3');
    tracker.clear('w1');
    expect(tracker.takePending('w1')).toEqual([]);

    const detail = (fact: RuntimeWorkerDetail['fact']): RuntimeWorkerDetail => ({ turnId: 't1', fact });
    expect(isValidCliModelOutputDetail(detail({ type: 'turn_started', payload: {} }))).toBe(false);
    expect(isValidCliModelOutputDetail(detail({ type: 'message', payload: { message_id: 'u1', role: 'user', text: 'hi' } }))).toBe(false);
    expect(isValidCliModelOutputDetail(detail({ type: 'message', payload: { message_id: 's1', role: 'system', text: 'err' } }))).toBe(false);
    expect(isValidCliModelOutputDetail(detail({ type: 'turn_end', payload: { status: 'failed' } }))).toBe(false);
    expect(isValidCliModelOutputDetail(detail({ type: 'message', payload: { message_id: 'a1', role: 'assistant', text: 'hello' } }))).toBe(true);
    expect(isValidCliModelOutputDetail(detail({ type: 'tool_start', payload: { call_id: 'c1', tool_name: 'read', arguments: {} } }))).toBe(true);
    expect(isValidCliModelOutputDetail(detail({ type: 'turn_end', payload: { status: 'completed' } }))).toBe(true);

    const home = makeTempDir('nano-thread-img-');
    const pngBase64 = Buffer.from('fake-png-bytes').toString('base64');
    const formatted = formatThreadDeliveryWithImages(
      'Look at this image',
      [{ mediaType: 'image/png', data: pngBase64, name: 'screen.png' }],
      home,
    );
    expect(formatted).toContain('[Staged thread images]');
    expect(formatted).toContain('screen.png (image/png) -> ');
  });

  it('HostMcpGateway inbox(read) fetches raster images, returns MCP image blocks, calls inbox.prepare BEFORE onToolTrace with lightweight digest + redacted flag', async () => {
    const redaction = new SecretRedactionCore();
    redaction.registerValues(['sk_secret_token_987654']);
    const callOrder: string[] = [];
    const preparedCalls: Array<Record<string, unknown>> = [];
    const imageCalls: Array<Record<string, unknown>> = [];
    const traces: Array<Record<string, unknown>> = [];
    const pngBase64 = Buffer.from('raster-image-payload').toString('base64');

    const inboxReadResult = {
      target: 'c_1',
      messages: [
        {
          id: 'm_1',
          content: [
            { type: 'text', text: 'Here is key sk_secret_token_987654' },
            { type: 'image', content_type: 'image/png', url: '/att/1.png', file_name: 'shot.png' },
          ],
        },
      ],
    };

    const onProductCall = vi.fn<HostMcpGatewayOptions['onProductCall']>(async (method, args) => {
      callOrder.push(`product:${method}`);
      if (method === 'inbox') return inboxReadResult;
      if (method === 'inbox.image') {
        imageCalls.push(args);
        return { data: pngBase64, source: { conversationId: 'conv-1', messageId: 'msg-1', url: '/att/1.png' } };
      }
      if (method === 'inbox.prepare') {
        preparedCalls.push(args);
        return { prepared: true };
      }
      if (method === 'read_messages') {
        return { messages: [{ message_id: 'm_2', content: 'Another sk_secret_token_987654' }] };
      }
      return { ok: true };
    });

    const turn: ReturnType<HostMcpGatewayOptions['getActiveTurn']> = {
      turnId: 't1',
      sessionId: 's1',
      conversationId: 'c1',
      inputSource: 'user',
      interactive: true,
      isExternalEvent: false,
      hasDirectOwnerRequest: true,
      unattendedFallback: 'deny',
      ownerRequestRefs: new Set(),
    };

    const gateway = new HostMcpGateway({
      agentId: 'a1',
      sessionId: 's1',
      mode: 'global',
      personal: false,
      agentHome: '.',
      workspace: '.',
      isToolAllowed: () => true,
      getActiveTurn: () => turn,
      requestHumanApproval: async () => 'rejected',
      redaction,
      onProductCall,
      onToolTrace: trace => {
        callOrder.push(`trace:${trace.phase}`);
        traces.push(trace as unknown as Record<string, unknown>);
      },
    });

    const result = await gateway.dispatchToolCall('inbox', { action: 'read', target: 'c_1' }, 'call-img-1', new AbortController().signal);
    expect(result.isError).toBeUndefined();
    expect(imageCalls).toEqual([{ url: '/att/1.png', message_id: 'm_1' }]);
    // MCP caller receives redacted text + full base64 image block.
    expect(result.content).toHaveLength(2);
    expect(String(result.content[0]!.text)).toContain('[redacted]');
    expect(String(result.content[0]!.text)).not.toContain('sk_secret_token_987654');
    expect(result.content[1]).toEqual({ type: 'image', data: pngBase64, mimeType: 'image/png' });

    // inbox.prepare MUST precede trace:end, carrying redacted: true and lightweight sha256 image digest block.
    const prepareIdx = callOrder.indexOf('product:inbox.prepare');
    const traceEndIdx = callOrder.indexOf('trace:end');
    expect(prepareIdx).toBeGreaterThan(-1);
    expect(traceEndIdx).toBeGreaterThan(prepareIdx);

    const expectedSha = createHash('sha256').update(pngBase64).digest('hex');
    const expectedTraceContent = [
      { type: 'text', text: String(result.content[0]!.text) },
      { type: 'image', mediaType: 'image/png', name: 'shot.png', sha256: expectedSha },
    ];
    expect(preparedCalls[0]).toEqual({ content: expectedTraceContent, redacted: true });
    expect(traces.find(t => t.phase === 'end')?.content).toEqual(expectedTraceContent);

    // Redacted read_messages also calls inbox.prepare with redacted: true before trace:end.
    const readRes = await gateway.dispatchToolCall('read_messages', { target: 'c_1' }, 'call-rm-1', new AbortController().signal);
    expect(readRes.isError).toBeUndefined();
    expect(preparedCalls).toHaveLength(2);
    expect(preparedCalls[1]).toMatchObject({ redacted: true });
  });

  it('CliMainRuntime records inboxDelivered for batched startQueuedTurn inputs and Codex mid-turn steer only AFTER driver.send + model output, never on failure', async () => {
    const dataRoot = makeTempDir('nano-cli-main-receipts-');
    const workspace = makeTempDir('nano-cli-ws-');
    const agent: AgentConfiguration = {
      agentId: 'a-codex',
      revision: '1',
      model: 'gpt-5',
      provider: 'codex',
      mode: 'global',
      mainRuntime: 'codex',
      workspace,
    };

    const runtime = new CliMainRuntime({
      nodeId: 'node-1',
      ownerId: 'owner-1',
      dataRoot,
      agents: [agent],
    });
    const notifications: Array<{ method: string; params: Record<string, unknown> }> = [];
    runtime.onNotification((method, params) => {
      notifications.push({ method, params: params as Record<string, unknown> });
    });

    try {
      await runtime.start();
      await runtime.request('session.ensure', {
        sessionId: 'sess-codex',
        agentId: 'a-codex',
        ownerId: 'owner-1',
        cwd: workspace,
        revision: '1',
      });

      const slot = (runtime as unknown as { sessions: Map<string, any> }).sessions.get('sess-codex');
      const ledger = (runtime as unknown as { ledgerFor: (id: string) => HostEventLedger }).ledgerFor('a-codex');
      const confirmOutput = (runtime as unknown as { confirmTurnModelOutput: (s: any) => void }).confirmTurnModelOutput.bind(runtime);
      const startQueued = (runtime as unknown as { startQueuedTurn: (s: any) => void }).startQueuedTurn.bind(runtime);

      // Stub ensureLiveDriver with a controllable mock driver (no subprocess spawned).
      let steerGate = Promise.withResolvers<void>();
      let sentTexts: string[] = [];
      const mockDriver = {
        ended: false,
        sessionId: 'cli-sess-1',
        send: vi.fn(async (text: string) => {
          sentTexts.push(text);
          if (text.includes('STEER_WAIT')) {
            await steerGate.promise;
          }
          return 'turn-drv-1';
        }),
        stop: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
      };
      slot.driver = mockDriver;
      (runtime as unknown as { ensureLiveDriver: () => Promise<void> }).ensureLiveDriver = async () => {};

      // 1. Submit initial inbox notification; before model output -> NOT in inboxDelivered.
      await runtime.request('session.submit', {
        sessionId: 'sess-codex',
        inputId: 'wake-initial',
        mode: 'steer',
        content: [{ type: 'text', text: 'Inbox wake 1' }],
        source: { kind: 'system', actorId: 'a-codex', channel: 'inbox', messageId: 'wake-initial' },
      });
      await vi.waitFor(() => expect(sentTexts.length).toBe(1));
      expect(ledger.workRootPage('sess-codex', -1).inboxDelivered).toBeUndefined();
      expect(await runtime.request('session.work.check', { sessionId: 'sess-codex', afterSeq: 999 })).toEqual({ rootSettled: false });

      // 2. While running, submit Codex mid-turn steer inbox wake whose driver.send is still pending.
      await runtime.request('session.submit', {
        sessionId: 'sess-codex',
        inputId: 'wake-steer-1',
        mode: 'steer',
        content: [{ type: 'text', text: 'STEER_WAIT inbox 2' }],
        source: { kind: 'system', actorId: 'a-codex', channel: 'inbox', messageId: 'wake-steer-1' },
      });

      // Model output arrives BEFORE steer driver.send resolves -> MUST confirm wake-initial ONLY, NOT wake-steer-1!
      confirmOutput(slot);
      expect(ledger.workRootPage('sess-codex', -1).inboxDelivered).toEqual(['wake-initial']);

      // Now steer driver.send resolves -> still NOT confirmed until post-send model output!
      steerGate.resolve();
      await new Promise(r => setTimeout(r, 15));
      expect(ledger.workRootPage('sess-codex', -1).inboxDelivered).toEqual(['wake-initial']);

      // Post-send model output arrives -> NOW wake-steer-1 IS confirmed!
      confirmOutput(slot);
      expect(ledger.workRootPage('sess-codex', -1).inboxDelivered).toEqual(['wake-initial', 'wake-steer-1']);

      // session.work.check reports rootSettled: false while inboxDelivered is unconfirmed even after turn ends.
      slot.activeTurnDone.resolve({ state: 'completed', text: 'done' });
      await slot.activeTurnPromise;
      expect(await runtime.request('session.work.check', { sessionId: 'sess-codex', afterSeq: 999 })).toEqual({ rootSettled: false });

      await runtime.request('session.inbox-delivered.confirm', {
        sessionId: 'sess-codex',
        inputIds: ['wake-initial', 'wake-steer-1'],
      });
      expect(await runtime.request('session.work.check', { sessionId: 'sess-codex', afterSeq: 999 })).toEqual({ rootSettled: true });

      // 3. Batched queued inputs via startQueuedTurn (inbox + inbox-background) all confirm together on model output.
      slot.queuedInputs.push(
        {
          inputId: 'wake-batch-1',
          text: 'batch 1',
          source: { kind: 'system', actorId: 'a-codex', channel: 'inbox', messageId: 'wake-batch-1' },
          projectedContent: [{ type: 'text', text: 'batch 1' }],
          rawContent: [{ type: 'text', text: 'batch 1' }],
          inputSource: 'user',
          route: 'interactive',
          interactive: true,
          isExternalEvent: false,
          stagedMedia: [],
        },
        {
          inputId: 'wake-batch-2',
          text: 'batch 2',
          source: { kind: 'system', actorId: 'a-codex', channel: 'inbox-background', messageId: 'wake-batch-2' },
          projectedContent: [{ type: 'text', text: 'batch 2' }],
          rawContent: [{ type: 'text', text: 'batch 2' }],
          inputSource: 'schedule',
          route: 'unattended',
          interactive: false,
          isExternalEvent: false,
          stagedMedia: [],
        },
      );
      startQueued(slot);
      await vi.waitFor(() => expect(sentTexts.length).toBe(3));
      expect(ledger.workRootPage('sess-codex', -1).inboxDelivered).toBeUndefined();
      confirmOutput(slot);
      expect(ledger.workRootPage('sess-codex', -1).inboxDelivered).toEqual(['wake-batch-1', 'wake-batch-2']);
      slot.activeTurnDone.resolve({ state: 'completed', text: 'batch done' });
      await slot.activeTurnPromise;
      await runtime.request('session.inbox-delivered.confirm', {
        sessionId: 'sess-codex',
        inputIds: ['wake-batch-1', 'wake-batch-2'],
      });

      // 4. Failed turn without model output MUST NEVER record inboxDelivered.
      await runtime.request('session.submit', {
        sessionId: 'sess-codex',
        inputId: 'wake-fail',
        mode: 'steer',
        content: [{ type: 'text', text: 'will fail' }],
        source: { kind: 'system', actorId: 'a-codex', channel: 'inbox', messageId: 'wake-fail' },
      });
      await vi.waitFor(() => expect(sentTexts.length).toBe(4));
      slot.activeTurnDone.resolve({ state: 'failed', text: 'network error' });
      await slot.activeTurnPromise;
      expect(ledger.workRootPage('sess-codex', -1).inboxDelivered).toBeUndefined();
      expect(notifications.some(n => n.method === 'session.work.changed')).toBe(true);
    } finally {
      await runtime.shutdown();
    }
  });

  it('LocalCliWorkers.deliverThread tracks only user_message, forwards images, emits onThreadConsumed on output/completed and NOT on failure', async () => {
    const home = makeTempDir('nano-cli-workers-receipts-');
    const ledger = new HostEventLedger(home);
    const consumed: Array<{ workerId: string; threadTarget: string; bindingCreatedAt?: number; messageIds: string[] }> = [];
    const sentPrompts: string[] = [];
    const workers = new LocalCliWorkers({
      agentId: 'a1',
      rootSessionId: 'root-1',
      agentHome: home,
      getConfig: () => ({
        agentId: 'a1',
        revision: '1',
        model: 'gpt-5',
        provider: 'codex',
        mode: 'global',
        mainRuntime: 'codex',
        workspace: home,
      }),
      ledger,
      onWorkChanged: () => {},
      onProductCall: async () => ({ ok: true }),
      onWorkerCallback: () => {},
      onThreadTerminated: () => {},
      onThreadConsumed: event => consumed.push(event),
    });

    try {
      const mockDriver = {
        ended: false,
        sessionId: 'cli-w-1',
        send: vi.fn(async (text: string) => { sentPrompts.push(text); }),
        stop: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
      };
      const workerHandle = {
        workerId: 'w-thread-1',
        rootSessionId: 'root-1',
        agentId: 'a1',
        label: 'ThreadWorker',
        runtime: 'codex',
        cwd: home,
        hadThreadOrigin: true,
        thread: { target: 'c_1:m_root', canonical: 'conv-1:root-1', bindingCreatedAt: 777 },
        threadTurn: true,
        state: 'completed',
        activeCallId: 'call-1',
        launchedTurns: new Set<string>(),
        cliSessionId: 'cli-w-1',
        lastSummary: '',
        reports: [],
        events: [],
        driver: mockDriver,
      };
      (workers as unknown as { workers: Map<string, unknown> }).workers.set('w-thread-1', workerHandle);
      const flush = (workers as unknown as { flushThreadConsumed: (w: unknown) => void }).flushThreadConsumed.bind(workers);
      const finish = (workers as unknown as { finish: (w: unknown, state: 'completed' | 'failed' | 'interrupted', text: string) => void }).finish.bind(workers);

      // 1. fallback_notice MUST NOT emit onThreadConsumed even on completion.
      const fbRes = await workers.deliverThread({
        workerId: 'w-thread-1',
        threadTarget: 'conv-1:root-1',
        messageId: 'm-fb',
        mode: 'fallback_notice',
        bindingCreatedAt: 777,
        text: '[Host fallback notice]',
      });
      expect(fbRes.delivered).toBe(true);
      flush(workerHandle);
      finish(workerHandle, 'completed', 'ok');
      expect(consumed).toEqual([]);

      // 2. user_message with image stages the image and emits onThreadConsumed on valid model output.
      workerHandle.state = 'completed';
      workerHandle.driver = mockDriver;
      const pngBase64 = Buffer.from('img-bytes').toString('base64');
      const userRes = await workers.deliverThread({
        workerId: 'w-thread-1',
        threadTarget: 'conv-1:root-1',
        messageId: 'm-user-1',
        mode: 'user_message',
        bindingCreatedAt: 777,
        text: 'Check screenshot',
        images: [{ mediaType: 'image/png', data: pngBase64, name: 'bug.png' }],
      });
      expect(userRes.delivered).toBe(true);
      expect(sentPrompts.at(-1)).toContain('[Staged thread images]');
      expect(sentPrompts.at(-1)).toContain('bug.png (image/png) -> ');
      expect(consumed).toEqual([]);

      flush(workerHandle);
      expect(consumed).toEqual([
        {
          workerId: 'w-thread-1',
          threadTarget: 'conv-1:root-1',
          bindingCreatedAt: 777,
          messageIds: ['m-user-1'],
        },
      ]);
      // Completing after flush does NOT double-emit.
      finish(workerHandle, 'completed', 'replied');
      expect(consumed).toHaveLength(1);

      // 3. Failure before model output MUST NOT emit onThreadConsumed!
      workerHandle.state = 'completed';
      workerHandle.driver = mockDriver;
      workerHandle.thread = { target: 'c_1:m_root', canonical: 'conv-1:root-1', bindingCreatedAt: 777 };
      await workers.deliverThread({
        workerId: 'w-thread-1',
        threadTarget: 'conv-1:root-1',
        messageId: 'm-user-fail',
        mode: 'user_message',
        bindingCreatedAt: 777,
        text: 'Will fail before model',
      });
      finish(workerHandle, 'failed', 'process crashed');
      expect(consumed).toHaveLength(1);

      // 4. Non-steering CLI worker (claude / antigravity): M2 delivered while M1 is actively running
      // MUST NOT be flushed on M1's in-flight output or M1's turn completion; only after M2's turn outputs!
      workerHandle.runtime = 'claude';
      workerHandle.state = 'completed';
      workerHandle.driver = mockDriver;
      workerHandle.thread = { target: 'c_1:m_root', canonical: 'conv-1:root-1', bindingCreatedAt: 777 };
      await workers.deliverThread({
        workerId: 'w-thread-1',
        threadTarget: 'conv-1:root-1',
        messageId: 'm-turn1',
        mode: 'user_message',
        bindingCreatedAt: 777,
        text: 'Turn 1 message',
      });
      // Worker is now running M1. M2 arrives concurrently and is buffered for next turn.
      expect(workerHandle.state).toBe('running');
      await workers.deliverThread({
        workerId: 'w-thread-1',
        threadTarget: 'conv-1:root-1',
        messageId: 'm-turn2-queued',
        mode: 'user_message',
        bindingCreatedAt: 777,
        text: 'Turn 2 queued message',
      });
      // M1 produces stream output + finishes turn 1 -> ONLY m-turn1 is flushed, NOT m-turn2-queued!
      flush(workerHandle);
      expect(consumed.at(-1)?.messageIds).toEqual(['m-turn1']);
      finish(workerHandle, 'completed', 'done turn 1');
      expect(consumed.map(c => c.messageIds).flat()).not.toContain('m-turn2-queued');
      // Now M2's turn actually produces model output -> m-turn2-queued is promoted & flushed!
      flush(workerHandle);
      expect(consumed.at(-1)?.messageIds).toEqual(['m-turn2-queued']);
    } finally {
      ledger.close();
    }
  });

  it('HostEventLedger.lookupInput isolates mid-turn steered inputs from earlier model output in the same turn', () => {
    const home = makeTempDir('nano-ledger-steer-seq-');
    const ledger = new HostEventLedger(home);
    try {
      const ev1 = ledger.appendEvent('s-steer', 1, 'user/message', { text: 'msg1' }, 100);
      ledger.recordInput({ sessionId: 's-steer', inputId: 'in-1', seq: ev1.seq, turn: 1, content: [{ type: 'text', text: 'msg1' }] });
      expect(ledger.lookupInput('s-steer', 'in-1').providerDelivered).toBe(false);

      // Output occurs after seq1 -> in-1 becomes providerDelivered: true
      ledger.recordTurnModelOutput('s-steer', 1);
      expect(ledger.lookupInput('s-steer', 'in-1').providerDelivered).toBe(true);

      // Steered input in-2 arrives at seq2 > seq1 in the SAME turn 1 -> MUST be providerDelivered: false until post-steer output!
      const ev2 = ledger.appendEvent('s-steer', 1, 'user/message', { text: 'msg2 steered' }, 200);
      ledger.recordInput({ sessionId: 's-steer', inputId: 'in-2', seq: ev2.seq, turn: 1, content: [{ type: 'text', text: 'msg2 steered' }] });
      expect(ledger.lookupInput('s-steer', 'in-2').providerDelivered).toBe(false);

      // Post-steer output arrives -> NOW in-2 becomes providerDelivered: true!
      ledger.recordTurnModelOutput('s-steer', 1);
      expect(ledger.lookupInput('s-steer', 'in-2').providerDelivered).toBe(true);
    } finally {
      ledger.close();
    }
  });
});
