import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import type { RelayInput } from '@nano/product-contracts';
import { DEFAULT_REVIEW_RETRY_DELAYS_MS } from '../src/inbox-review.js';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';
import { createGlobalAgent } from './global-agent-fixture.js';

const dmInput = (id: string, content = `msg ${id}`): RelayInput => ({
  agent_id: 'pa',
  conversation_id: 'c_peer',
  relay_task_id: `relay-${id}`,
  idempotency_key: `key-${id}`,
  metadata: { personal_unclassified: true, conversation_type: 'direct' },
  message: { id, content, sender_type: 'user', sender_user_id: 'u_peer', attachments: [] },
});

it('exhausts bounded exponential backoff (30s -> 2m -> 10m -> 30m), settles relay receipt completed, and delivers one terminal notice without inbox(action="review")', async () => {
  let now = 10_000_000;
  const inbox = new InboxStore(':memory:', () => now);
  const store = new NodeStore(':memory:', 'owner');
  const receipts: { id: string; status: string }[] = [];
  const submissions: any[] = [];
  let reviewCalls = 0;
  const config = {
    agentId: 'pa',
    mode: 'global' as const,
    workspace: '/tmp',
    revision: '1',
    provider: 'p',
    model: 'm',
    personal: { bindingId: 'b', ownerId: 'owner', conversationId: 'owner-chat', epoch: 1 },
  };
  const product = createGlobalAgent({
    nodeId: 'n',
    agents: [config],
    store,
    inbox,
    clockNow: () => now,
    onError: () => {},
    runtime: {
      request: async (method, args: any) => {
        if (method === 'pa.review') {
          reviewCalls++;
          return { decision: 'unavailable', reason: 'provider 503 outage' };
        }
        if (method === 'session.submit') {
          submissions.push(args);
          return { accepted: true, durable: true };
        }
        if (method === 'session.work.children') return { children: [] };
        return { events: [], status: 'idle', durable: true };
      },
    },
    relay: {
      ready: true,
      request: async (type, args: any) => {
        if (type === 'node.delivery_receipt') {
          receipts.push({ id: String(args.relay_task_id), status: String(args.delivery_status) });
          return { type: 'ack', payload: { ok: true } };
        }
        const result = type === 'pa.source.admit'
          ? { allowed: true, is_owner: false, delivery: 'participant', conversation_type: 'direct', channel: 'web' }
          : type === 'pa.sources'
            ? { policy: { revision: 1 }, items: [{ id: 'c_peer', excluded: false }] }
            : type === 'pa.incidents.pending' || type === 'pa.observations.read'
              ? { items: [] }
              : type === 'conversation.query'
                ? { name: 'Peer DM', conversations: [] }
                : {};
        return { type: 'ack', payload: { ok: true, result } };
      },
    },
  });

  try {
    await product.receive(dmInput('m-exhaust'));
    expect(reviewCalls).toBe(1);
    expect(inbox.reviews.get('pa', 'm-exhaust')).toMatchObject({
      state: 'failed',
      retry_count: 1,
      retry_after: now + DEFAULT_REVIEW_RETRY_DELAYS_MS[0],
      retry_status: 'retrying',
    });
    expect(submissions.filter(s => s.source?.channel === 'input-review')).toHaveLength(0);
    expect(receipts.some(r => r.id === 'relay-m-exhaust' && r.status === 'completed')).toBe(false);

    // Duplicate redelivery while retrying keeps receipt accepted and never prematurely completes.
    await product.receive(dmInput('m-exhaust'));
    expect(reviewCalls).toBe(1);
    expect(receipts.some(r => r.id === 'relay-m-exhaust' && r.status === 'completed')).toBe(false);

    // Step through all 4 scheduled automatic retries: +30s, +2m, +10m, +30m.
    for (let i = 0; i < DEFAULT_REVIEW_RETRY_DELAYS_MS.length; i++) {
      now += DEFAULT_REVIEW_RETRY_DELAYS_MS[i]! - 1;
      await product.tickBackground();
      expect(reviewCalls).toBe(i + 1);
      now += 1;
      await product.tickBackground();
      expect(reviewCalls).toBe(i + 2);
    }

    // After 5 total attempts (initial + 4 retries), the row is terminal/exhausted.
    expect(inbox.reviews.get('pa', 'm-exhaust')).toMatchObject({
      state: 'failed',
      retry_count: 5,
      retry_status: 'exhausted',
      event_delivered: true,
    });
    expect(inbox.reviews.get('pa', 'm-exhaust')?.retry_after).toBeUndefined();
    expect(inbox.reviews.nextDueAt('pa')).toBeUndefined();
    await expect.poll(() => receipts).toContainEqual({ id: 'relay-m-exhaust', status: 'completed' });

    const failureNotices = submissions.filter(s => s.source?.channel === 'input-review');
    expect(failureNotices).toHaveLength(1);
    const noticeText = String(failureNotices[0].content[0].text);
    const noticePayload = JSON.parse(String(failureNotices[0].content[1].text));
    expect(noticeText).toContain('technical failure');
    expect(noticeText).not.toContain('inbox(action="review"');
    expect(noticePayload).toMatchObject({ error_code: 'review_unavailable' });
    expect(noticePayload.message_id.length).toBeLessThanOrEqual(8);
    expect(noticePayload.conversation_id.length).toBeLessThanOrEqual(8);

    // Further clock advancement never retries exhausted failures again.
    now += 3_600_000;
    await product.tickBackground();
    expect(reviewCalls).toBe(5);
  } finally {
    await product.stop();
    inbox.close();
    store.close();
  }
});

it('recovers startup interrupted review immediately on recovery and settles relay receipt when final restart attempt exhausts retries', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pa-interrupted-retry-'));
  const dbPath = join(home, 'inbox.db');
  let now = 20_000_000;
  try {
    // Prepare two classified rows left in 'reviewing' across a crash:
    // 1) m-recover: retry_count = 0 -> immediate retry on startup recovery -> admitted
    // 2) m-crash-exhaust: retry_count = 4 -> exhausted on startup -> terminal notice + completed relay receipt
    let inbox = new InboxStore(dbPath, () => now);
    for (const id of ['m-recover', 'm-crash-exhaust']) {
      inbox.acceptRelay(dmInput(id), false);
      inbox.stagePersonal({ ...dmInput(id), metadata: { personal_delivery: 'participant', personal_is_owner: false, conversation_type: 'direct' } }, true, 0);
    }
    inbox.reviews.begin('pa', 'm-recover');
    for (let attempt = 0; attempt < 4; attempt++) {
      const gen = attempt === 0
        ? inbox.reviews.begin('pa', 'm-crash-exhaust')!
        : inbox.reviews.beginBatch('pa', 'c_peer', 20, now)[0]!.generation;
      inbox.reviews.settle('pa', 'm-crash-exhaust', gen, { state: 'failed', reason: 'outage', error_code: 'review_unavailable' }, now);
      now += DEFAULT_REVIEW_RETRY_DELAYS_MS[attempt]!;
    }
    // Claim 5th attempt right before crash (leaving review_state='reviewing', retry_count=4).
    const finalClaim = inbox.reviews.beginBatch('pa', 'c_peer', 20, now);
    expect(finalClaim.map(c => c.input.message.id)).toEqual(['m-crash-exhaust']);
    // Also verify a cancelAgent-retired reviewing row for another PA is never resurrected on reopen.
    const retiredInput: RelayInput = { ...dmInput('m-retired'), agent_id: 'pa-retired', relay_task_id: 'relay-m-retired', idempotency_key: 'key-m-retired' };
    inbox.acceptRelay(retiredInput, false);
    inbox.stagePersonal({ ...retiredInput, metadata: { personal_delivery: 'participant', personal_is_owner: false, conversation_type: 'direct' } }, true, 0);
    inbox.reviews.begin('pa-retired', 'm-retired');
    inbox.cancelAgent('pa-retired');
    inbox.close();

    // Restart node: reopen InboxStore with synchronized logical clock.
    inbox = new InboxStore(dbPath, () => now);
    expect(inbox.reviews.failures('pa-retired', false)).toEqual([]);
    expect(inbox.reviews.failures('pa-retired', true)).toEqual([]);
    expect(inbox.reviews.nextDueAt('pa-retired')).toBeUndefined();
    expect(inbox.check('pa-retired', true).review_failures).toEqual([]);
    expect(inbox.reviews.get('pa', 'm-recover')).toMatchObject({
      state: 'failed',
      error_code: 'interrupted',
      retry_count: 1,
      retry_after: now,
      retry_status: 'retrying',
    });
    expect(inbox.reviews.get('pa', 'm-crash-exhaust')).toMatchObject({
      state: 'failed',
      error_code: 'interrupted',
      retry_count: 5,
      retry_status: 'exhausted',
    });
    expect(inbox.reviews.get('pa', 'm-crash-exhaust')?.retry_after).toBeUndefined();

    const store = new NodeStore(':memory:', 'owner');
    const receipts: { id: string; status: string }[] = [];
    const submissions: any[] = [];
    const config = {
      agentId: 'pa',
      mode: 'global' as const,
      workspace: '/tmp',
      revision: '1',
      provider: 'p',
      model: 'm',
      personal: { bindingId: 'b', ownerId: 'owner', conversationId: 'owner-chat', epoch: 1 },
    };
    const product = createGlobalAgent({
      nodeId: 'n',
      agents: [config],
      store,
      inbox,
      clockNow: () => now,
      onError: () => {},
      runtime: {
        request: async (method, args: any) => {
          if (method === 'pa.review') return { decision: 'allow', reason: 'recovered ok' };
          if (method === 'session.submit') {
            submissions.push(args);
            return { accepted: true, durable: true };
          }
          if (method === 'session.work.children') return { children: [] };
          return { events: [], status: 'idle', durable: true };
        },
      },
      relay: {
        ready: true,
        request: async (type, args: any) => {
          if (type === 'node.delivery_receipt') {
            receipts.push({ id: String(args.relay_task_id), status: String(args.delivery_status) });
            return { type: 'ack', payload: { ok: true } };
          }
          const result = type === 'pa.sources'
            ? { policy: { revision: 1 }, items: [{ id: 'c_peer', excluded: false }] }
            : type === 'pa.incidents.pending' || type === 'pa.observations.read'
              ? { items: [] }
              : type === 'conversation.query'
                ? { name: 'Peer DM', conversations: [] }
                : {};
          return { type: 'ack', payload: { ok: true, result } };
        },
      },
    });
    try {
      await product.recover();
      expect(inbox.reviews.get('pa', 'm-recover')?.state).toBe('admitted');
      expect(inbox.reviews.get('pa', 'm-crash-exhaust')?.event_delivered).toBe(true);
      await expect.poll(() => receipts).toContainEqual({ id: 'relay-m-crash-exhaust', status: 'completed' });
      const failureNotices = submissions.filter(s => s.source?.channel === 'input-review');
      expect(failureNotices).toHaveLength(1);
      expect(JSON.stringify(failureNotices[0])).not.toContain('inbox(action="review"');
      // Recovered high-priority DM wakes PA automatically.
      expect(submissions.some(s => s.source?.channel === 'inbox')).toBe(true);
    } finally {
      await product.stop();
      inbox.close();
      store.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it('keeps unclassified source() failures pending in settleSyncedTaskContext and preserves context_overflow without retrying', async () => {
  let now = 30_000_000;
  const inbox = new InboxStore(':memory:', () => now);
  const store = new NodeStore(':memory:', 'owner');
  let sourceDown = true;
  let reviewMode: 'overflow' | 'outage' = 'overflow';
  const submissions: any[] = [];
  const config = {
    agentId: 'pa',
    mode: 'global' as const,
    workspace: '/tmp',
    revision: '1',
    provider: 'p',
    model: 'm',
    personal: { bindingId: 'b', ownerId: 'owner', conversationId: 'owner-chat', epoch: 1 },
  };
  const product = createGlobalAgent({
    nodeId: 'n',
    agents: [config],
    store,
    inbox,
    clockNow: () => now,
    onError: () => {},
    runtime: {
      request: async (method, args: any) => {
        if (method === 'pa.review') {
          return reviewMode === 'overflow'
            ? { decision: 'unavailable', error_code: 'context_overflow', reason: 'Single message exceeds context window' }
            : { decision: 'unavailable', reason: 'temporary 503' };
        }
        if (method === 'session.submit') {
          submissions.push(args);
          return { accepted: true, durable: true };
        }
        if (method === 'session.work.children') return { children: [] };
        return { events: [], status: 'idle', durable: true };
      },
    },
    relay: {
      ready: true,
      request: async (type) => {
        if (type === 'pa.source.admit') {
          if (sourceDown) throw new Error('network blip');
          return { type: 'ack', payload: { ok: true, result: { allowed: true, is_owner: false, delivery: 'participant', conversation_type: 'direct', channel: 'web' } } };
        }
        const result = type === 'pa.input.context'
          ? { current: { id: 'm-sync', content: 'huge' }, previous: [], omissions: [] }
          : type === 'pa.sources'
            ? { policy: { revision: 1 }, items: [{ id: 'c_peer', excluded: false }] }
            : { items: [] };
        return { type: 'ack', payload: { ok: true, result } };
      },
    },
  });

  try {
    const binding = await product.heartbeatBinding(config);
    inbox.acceptRelay(dmInput('m-sync', 'huge'), false);
    // 1) Transient source() error keeps unclassified row pending without entering failed_retrying or spinning nextDueAt.
    await product.settleSyncedTaskContext('pa', binding.sessionId);
    expect(inbox.reviews.get('pa', 'm-sync')?.state).toBe('pending');
    expect(inbox.reviews.nextDueAt('pa')).toBeUndefined();

    // 2) Once source() succeeds, single-message context_overflow settles immediately as not_retryable terminal.
    sourceDown = false;
    await product.settleSyncedTaskContext('pa', binding.sessionId);
    expect(inbox.reviews.get('pa', 'm-sync')).toMatchObject({
      state: 'failed',
      error_code: 'context_overflow',
      retry_status: 'not_retryable',
      event_delivered: true,
    });
    expect(inbox.reviews.nextDueAt('pa')).toBeUndefined();
    expect(submissions.filter(s => s.source?.channel === 'input-review')).toHaveLength(1);

    // 3) Retryable failure in settleSyncedTaskContext arms nextDueAt without prematurely emitting a terminal notice.
    reviewMode = 'outage';
    inbox.acceptRelay(dmInput('m-sync-retry', 'normal'), false);
    await product.settleSyncedTaskContext('pa', binding.sessionId);
    expect(inbox.reviews.get('pa', 'm-sync-retry')).toMatchObject({
      state: 'failed',
      error_code: 'review_unavailable',
      retry_status: 'retrying',
      retry_after: now + DEFAULT_REVIEW_RETRY_DELAYS_MS[0],
    });
    expect(inbox.reviews.nextDueAt('pa')).toBe(now + DEFAULT_REVIEW_RETRY_DELAYS_MS[0]);
    expect(submissions.filter(s => s.source?.channel === 'input-review')).toHaveLength(1);
  } finally {
    await product.stop();
    inbox.close();
    store.close();
  }
});
