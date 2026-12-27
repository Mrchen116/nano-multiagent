import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeWorkerDetail } from '@nano/product-contracts';
import { HostEventLedger } from '../src/ledger/event-ledger.js';
import { SecretRedactionCore } from '../src/credentials/redaction-core.js';
import { HostMcpGateway, type HostMcpGatewayOptions } from '../src/mcp/host-gateway.js';
import {
  formatThreadDeliveryWithImages,
  isValidCliModelOutputDetail,
  ThreadConsumptionTracker,
} from '../src/runtime/thread-consumption.js';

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

describe('Agent receipt semantics (cli-runtime ledger and host-gateway)', () => {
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
});
