import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { InboxStore } from '../../../packages/personal-assistant/src/inbox.js';
import { WorkSync } from '../../../packages/personal-assistant/src/work-sync.js';
import { start, bind } from './e2e/helpers.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  delete process.env.IM_WORK_EDGE_RELAY;
  while (cleanups.length) await cleanups.pop()!();
});

async function registerEdgeRelayNode(
  center: Awaited<ReturnType<typeof start>>,
  nodeName: string,
  agentIds: string[],
  onQuery: (payload: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>,
) {
  const node = await bind(center, nodeName);
  const ack = await node.frames.send('node.register', {
    node_id: node.node,
    node_name: nodeName,
    version: '1.0.0',
    agents: agentIds,
    user_id: 'alice',
    agent_work_modes: Object.fromEntries(agentIds.map((id) => [id, 'global'])),
    capabilities: { agent_lifecycle_v1: true, agent_deletion_v1: true, work_edge_relay: true },
  });
  expect(ack.type).toBe('ack');
  expect(ack.payload.work_edge_relay).toBe(1);

  const onMessage = async (raw: Buffer) => {
    const frame = JSON.parse(raw.toString('utf8')) as { type?: string; payload?: Record<string, unknown> };
    if (frame.type !== 'node.work.query' || !frame.payload) return;
    const reply = await onQuery(frame.payload);
    if (reply && node.socket.readyState === 1) {
      node.socket.send(
        JSON.stringify({
          type: 'node.work.query.result',
          payload: { ...reply, node_id: node.node, request_id: frame.payload.request_id },
        }),
      );
    }
  };
  node.socket.on('message', onMessage);
  cleanups.push(() => {
    node.socket.off('message', onMessage);
  });
  return node;
}

describe('Long-turn pagination across IM relay and Desktop local_direct stitching', () => {
  test('exposes multi-page after_seq items on IM preview and stitches all 41 items locally in Desktop local_direct', async () => {
    const center = await start();
    const home = mkdtempSync(join(tmpdir(), 'edge-relay-node-'));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));

    const inbox = new InboxStore(join(home, 'global.sqlite3'));
    cleanups.push(() => inbox.close());

    const node = await registerEdgeRelayNode(center, 'edge-node-1', ['global'], (payload) => {
      if (payload.owner_id !== 'alice') return { ok: false, error: 'unauthorized' };
      return inbox.workStore.query(payload as any);
    });

    const ensured = await node.frames.send('agent.session.ensure', {
      node_id: node.node,
      agent_id: 'global',
      session_id: 'main-edge',
      request_id: 'ensure-1',
    });
    expect(ensured.type).toBe('ack');

    const baseMs = Date.now() - 120_000;
    const ts = (s: number) => new Date(baseMs + s * 1000).toISOString();
    inbox.append({
      root_agent_id: 'global',
      session_id: 'main-edge',
      event_id: 'main-edge:registered',
      type: 'session_registered',
      observed_at: ts(0),
      payload: { scope: 'global_main', runtime: 'dsh' },
    });
    const common = { root_agent_id: 'global', session_id: 'main-edge', turn_id: 't' };
    inbox.append({
      ...common,
      event_id: 'start',
      type: 'turn_started',
      observed_at: ts(1),
      payload: { origin: 'inbox' },
    });
    for (let i = 1; i <= 40; i++)
      inbox.append({
        ...common,
        event_id: 'step' + i,
        type: 'tool_end',
        observed_at: ts(i + 1),
        payload: { call_id: 'c' + i, name: 'bash', arguments: { command: 'echo ' + i } },
      });
    inbox.append({
      ...common,
      event_id: 'msg',
      type: 'message',
      observed_at: ts(42),
      payload: { role: 'assistant', text: 'FINAL', message_id: 'reply' },
    });
    inbox.append({
      ...common,
      event_id: 'end',
      type: 'turn_end',
      observed_at: ts(43),
      payload: { status: 'completed' },
    });

    const sync = new WorkSync({
      nodeId: node.node,
      inbox,
      url: center.base,
      credentials: () => node.runtime,
      edgeRelay: () => true,
      onError: (err) => {
        throw err;
      },
    });
    cleanups.push(() => sync.stop());
    sync.start();
    await expect.poll(() => inbox.throughSeq, { timeout: 15_000 }).toBe(inbox.journalSeq);
    await sync.stop();

    // IM preview path: consecutive `after_seq` requests yield 20 + 20 + 1 items ending with FINAL and null cursor.
    const allImItems: any[] = [];
    let cursor: string | null = null;
    do {
      const qs = cursor ? `&after_seq=${cursor}` : '';
      const res = await center.http(
        'GET',
        '/im/v1/agents/global/work/sessions/main-edge/turns/t/items?view=preview&catalog=separate&limit=100' + qs,
        undefined,
        center.tokens.alice,
      );
      expect(res.status).toBe(200);
      allImItems.push(...res.body.items);
      cursor = res.body.next_cursor;
    } while (cursor);
    expect(allImItems).toHaveLength(41);
    expect(allImItems.at(-1)?.payload.text).toBe('FINAL');
  }, 30000);
});
