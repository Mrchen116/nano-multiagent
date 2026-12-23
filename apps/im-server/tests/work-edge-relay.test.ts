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
  // Re-register on the same WS with work_edge_relay capability enabled.
  const ack = await node.frames.send('node.register', {
    node_id: node.node,
    node_name: nodeName,
    version: '1.0.0',
    agents: agentIds,
    user_id: 'alice',
    agent_work_modes: Object.fromEntries(agentIds.map(id => [id, 'global'])),
    capabilities: { agent_lifecycle_v1: true, agent_deletion_v1: true, work_edge_relay: true },
  });
  expect(ack.type).toBe('ack');
  expect(ack.payload.work_edge_relay).toBe(1);

  const onMessage = async (raw: Buffer) => {
    const frame = JSON.parse(raw.toString('utf8')) as { type?: string; payload?: Record<string, unknown> };
    if (frame.type !== 'node.work.query' || !frame.payload) return;
    const reply = await onQuery(frame.payload);
    if (reply && node.socket.readyState === 1) {
      node.socket.send(JSON.stringify({
        type: 'node.work.query.result',
        payload: { ...reply, node_id: node.node, request_id: frame.payload.request_id },
      }));
    }
  };
  node.socket.on('message', onMessage);
  cleanups.push(() => { node.socket.off('message', onMessage); });
  return node;
}

describe('M3 Gateway node.work.query online proxy, multi-node routing & offline fallback', () => {
  test('proxies >20-turn history, full 20 KiB item detail, and old reply anchor online; falls back to IM skeleton when offline or IM_WORK_EDGE_RELAY=0', async () => {
    const center = await start();
    const home = mkdtempSync(join(tmpdir(), 'edge-relay-node-'));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));

    const inbox = new InboxStore(join(home, 'global.sqlite3'));
    cleanups.push(() => inbox.close());

    let queryCount = 0;
    const node = await registerEdgeRelayNode(center, 'edge-node-1', ['global'], payload => {
      queryCount++;
      if (payload.owner_id !== 'alice') return { ok: false, error: 'unauthorized' };
      return inbox.workStore.query(payload as any);
    });

    // Ensure main session is registered as current on IM.
    const ensured = await node.frames.send('agent.session.ensure', {
      node_id: node.node, agent_id: 'global', session_id: 'main-edge', request_id: 'ensure-1',
    });
    expect(ensured.type).toBe('ack');

    // Append 25 turns locally (turn-1 has old reply anchor & 20 KiB stdout detail).
    const fullDetailText = 'FULL_NODE_AUTHORITATIVE_LOG_'.repeat(700); // ~19.6 KiB
    const baseMs = Date.now() - 120_000;
    const ts = (s: number) => new Date(baseMs + s * 1000).toISOString();
    inbox.append({
      root_agent_id: 'global', session_id: 'main-edge', event_id: 'main-edge:registered',
      type: 'session_registered', observed_at: ts(0), payload: { scope: 'global_main', runtime: 'dsh' },
    });
    for (let i = 1; i <= 25; i++) {
      const turnId = `t-${i}`;
      inbox.append({
        root_agent_id: 'global', session_id: 'main-edge', turn_id: turnId, event_id: `start-${i}`,
        type: 'turn_started', observed_at: ts(i * 2), payload: { origin: 'inbox', started_at: ts(i * 2) },
      });
      inbox.append({
        root_agent_id: 'global', session_id: 'main-edge', turn_id: turnId, event_id: `tool-${i}`,
        type: 'tool_end', observed_at: ts(i * 2 + 1),
        payload: {
          call_id: `call-${i}`, name: 'bash',
          arguments: { command: `run step ${i}`, script: fullDetailText },
          presentation: { summary: `Step ${i} done`, detail: { stdout: fullDetailText } },
        },
      });
      if (i === 1) {
        inbox.append({
          root_agent_id: 'global', session_id: 'main-edge', turn_id: turnId, event_id: 'msg-sent-1',
          type: 'message_sent', observed_at: ts(i * 2 + 1),
          payload: { message_id: 'old-reply-1', conversation_id: 'chat-1', call_id: 'call-1' },
        });
      }
      inbox.append({
        root_agent_id: 'global', session_id: 'main-edge', turn_id: turnId, event_id: `end-${i}`,
        type: 'turn_end', observed_at: ts(i * 2 + 1),
        payload: { completed: true, finished_at: ts(i * 2 + 1), usage: { total_tokens: 1000 } },
      });
    }

    // Sync skeleton events via WorkSync with edgeRelay enabled.
    const sync = new WorkSync({
      nodeId: node.node, inbox, url: center.base, credentials: () => node.runtime,
      edgeRelay: () => true, onError: err => { throw err; },
    });
    cleanups.push(() => sync.stop());
    sync.start();
    await expect.poll(() => inbox.throughSeq, { timeout: 15_000 }).toBe(inbox.journalSeq);
    await sync.stop();

    // 1) Online view returns ALL 25 turns directly from Node (exceeding IM's 20-turn ring buffer).
    const onlineView = await center.http(
      'GET', '/im/v1/agents/global/work?view=summary&catalog=separate&timeline=combined&limit=50', undefined, center.tokens.alice,
    );
    expect(onlineView.status).toBe(200);
    expect(onlineView.body.detail_source).toBe('node');
    expect(onlineView.body.turns).toHaveLength(25);
    expect(onlineView.body.turns.at(-1).turn_id).toBe('t-1');

    // 2) Online item detail returns full 20 KiB stdout directly from Node (NOT stripped).
    const onlineItem = await center.http(
      'GET', '/im/v1/agents/global/work/sessions/main-edge/turns/t-1/items/tool%3Acall-1', undefined, center.tokens.alice,
    );
    expect(onlineItem.status).toBe(200);
    expect(onlineItem.body.detail_source).toBe('node');
    expect(onlineItem.body.offline_detail_omitted).toBeUndefined();
    expect(onlineItem.body.payload.detail.stdout).toBe(fullDetailText);

    // 3) Online focus resolves old reply anchor (>20 turns ago, evicted from IM turns) via Node!
    const onlineFocus = await center.http(
      'GET', '/im/v1/agents/global/work/focus?message_id=old-reply-1&catalog=separate', undefined, center.tokens.alice,
    );
    expect(onlineFocus.status).toBe(200);
    expect(onlineFocus.body.focus.turn.turn_id).toBe('t-1');
    expect(onlineFocus.body.focus.detail_source).toBe('node');
    expect(queryCount).toBeGreaterThanOrEqual(3);

    // 4) Disconnect Node -> IM seamlessly falls back to 20-turn skeleton + offline_detail_omitted=true!
    node.socket.close();
    await expect.poll(async () => {
      const r = await center.http('GET', '/im/v1/agents/global/work?view=summary&catalog=separate&timeline=combined&limit=50', undefined, center.tokens.alice);
      return r.body.node_connection_state;
    }, { timeout: 5_000 }).toBe('offline');

    const offlineView = await center.http(
      'GET', '/im/v1/agents/global/work?view=summary&catalog=separate&timeline=combined&limit=50', undefined, center.tokens.alice,
    );
    expect(offlineView.status).toBe(200);
    expect(offlineView.body.detail_source).toBe('im_skeleton');
    expect(offlineView.body.turns).toHaveLength(20);

    const offlineItem = await center.http(
      'GET', '/im/v1/agents/global/work/sessions/main-edge/turns/t-25/items/tool%3Acall-25', undefined, center.tokens.alice,
    );
    expect(offlineItem.status).toBe(200);
    expect(offlineItem.body.detail_source).toBe('im_skeleton');
    expect(offlineItem.body.offline_detail_omitted).toBe(true);
    expect(offlineItem.body.detail_deferred).toBeUndefined();
  }, 30_000);

  test('enforces strict error mapping (deleted->410, unauthorized->403, unavailable->fallback) and immediate disconnect failure', async () => {
    const center = await start();
    let mode: 'deleted' | 'unauthorized' | 'unavailable' | 'hang' = 'deleted';
    let onHangStarted!: () => void;
    const hangStarted = new Promise<void>(resolve => { onHangStarted = resolve; });

    const node = await registerEdgeRelayNode(center, 'err-node', ['global'], async () => {
      if (mode === 'hang') {
        onHangStarted();
        // Never reply; caller disconnects socket to test immediate 503 -> fallback without 5s wait.
        return await new Promise<Record<string, unknown>>(() => {});
      }
      return { ok: false, error: mode };
    });

    await node.frames.send('agent.session.ensure', {
      node_id: node.node, agent_id: 'global', session_id: 'err-main', request_id: 'ensure-err',
    });
    const appendRes = await node.frames.send('agent.work.append', {
      node_id: node.node, journal_id: 'j-err', from_seq: 1,
      events: [
        { seq: 1, event_id: 'e1', root_agent_id: 'global', session_id: 'err-main', type: 'session_registered', payload: { scope: 'global_main' } },
        { seq: 2, event_id: 'e2', root_agent_id: 'global', session_id: 'err-main', turn_id: 't1', type: 'turn_started', payload: { origin: 'inbox' } },
        { seq: 3, event_id: 'e3', root_agent_id: 'global', session_id: 'err-main', turn_id: 't1', type: 'tool_end', payload: { call_id: 'c1', name: 'bash', arguments: { command: 'ls', pad: 'x'.repeat(8000) } } },
        { seq: 4, event_id: 'e4', root_agent_id: 'global', session_id: 'err-main', turn_id: 't1', type: 'turn_end', payload: { completed: true } },
      ],
    });
    expect(appendRes.payload.through_seq).toBe(4);

    // 1) deleted -> 410 (never falls back to IM!)
    mode = 'deleted';
    const delRes = await center.http('GET', '/im/v1/agents/global/work/sessions/err-main/turns/t1/items/tool%3Ac1', undefined, center.tokens.alice);
    expect(delRes.status).toBe(410);

    // 2) unauthorized -> 403 (never falls back to IM!)
    mode = 'unauthorized';
    const unauthRes = await center.http('GET', '/im/v1/agents/global/work/sessions/err-main/turns/t1/items/tool%3Ac1', undefined, center.tokens.alice);
    expect(unauthRes.status).toBe(403);

    // 3) unavailable -> transparent IM skeleton fallback (200 OK!)
    mode = 'unavailable';
    const fallbackRes = await center.http('GET', '/im/v1/agents/global/work/sessions/err-main/turns/t1/items/tool%3Ac1', undefined, center.tokens.alice);
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.body.offline_detail_omitted).toBe(true);
    expect(fallbackRes.body.detail_source).toBe('im_skeleton');

    // 4) Socket disconnect during in-flight node.work.query falls back immediately (well under 5s timeout).
    mode = 'hang';
    const startedAt = Date.now();
    const pending = center.http('GET', '/im/v1/agents/global/work/sessions/err-main/turns/t1/items/tool%3Ac1', undefined, center.tokens.alice);
    await hangStarted;
    node.socket.close();
    const disconnectedRes = await pending;
    expect(disconnectedRes.status).toBe(200);
    expect(disconnectedRes.body.detail_source).toBe('im_skeleton');
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  }, 20_000);

  test('routes session-scoped queries by agent_work_sessions.node_id across multi-node sessions', async () => {
    const center = await start();
    const hits: string[] = [];

    const node1 = await registerEdgeRelayNode(center, 'multi-node-1', ['global'], payload => {
      hits.push(`node1:${String(payload.session_id)}`);
      return {
        ok: true,
        data: {
          item_id: 'tool:c-old', seq: 3, revision: 3, kind: 'tool', observed_at: null,
          detail_source: 'node', payload: { id: 'c-old', name: 'bash', status: 'completed', output: 'FROM_NODE_1' },
        },
      };
    });
    await node1.frames.send('agent.session.ensure', {
      node_id: node1.node, agent_id: 'global', session_id: 'sess-node-1', request_id: 'ens-n1',
    });
    await node1.frames.send('agent.work.append', {
      node_id: node1.node, journal_id: 'j-n1', from_seq: 1,
      events: [
        { seq: 1, event_id: 'n1-1', root_agent_id: 'global', session_id: 'sess-node-1', type: 'session_registered', payload: { scope: 'global_main' } },
        { seq: 2, event_id: 'n1-2', root_agent_id: 'global', session_id: 'sess-node-1', turn_id: 't1', type: 'turn_started', payload: { origin: 'inbox' } },
        { seq: 3, event_id: 'n1-3', root_agent_id: 'global', session_id: 'sess-node-1', turn_id: 't1', type: 'tool_end', payload: { call_id: 'c-old', name: 'bash' } },
      ],
    });

    // Bind node2, then simulate pa_restore moving global agent ownership to node2 while sess-node-1 remains on node1.
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(center.dbPath);
    try {
      db.prepare("UPDATE agent_profiles SET node_id='multi-node-2' WHERE agent_id IN ('global','assistant')").run();
    } finally { db.close(); }
    const node2 = await registerEdgeRelayNode(center, 'multi-node-2', ['global'], payload => {
      hits.push(`node2:${String(payload.session_id)}`);
      return {
        ok: true,
        data: {
          item_id: 'tool:c-new', seq: 3, revision: 3, kind: 'tool', observed_at: null,
          detail_source: 'node', payload: { id: 'c-new', name: 'bash', status: 'completed', output: 'FROM_NODE_2' },
        },
      };
    });
    await node2.frames.send('agent.work.append', {
      node_id: node2.node, journal_id: 'j-n2', from_seq: 1,
      events: [
        { seq: 1, event_id: 'n2-1', root_agent_id: 'global', session_id: 'sess-node-2', type: 'session_registered', payload: { scope: 'global_main', supersedes_session_id: 'sess-node-1' } },
        { seq: 2, event_id: 'n2-2', root_agent_id: 'global', session_id: 'sess-node-2', turn_id: 't2', type: 'turn_started', payload: { origin: 'inbox' } },
        { seq: 3, event_id: 'n2-3', root_agent_id: 'global', session_id: 'sess-node-2', turn_id: 't2', type: 'tool_end', payload: { call_id: 'c-new', name: 'bash' } },
      ],
    });

    const r1 = await center.http('GET', '/im/v1/agents/global/work/sessions/sess-node-1/turns/t1/items/tool%3Ac-old', undefined, center.tokens.alice);
    const r2 = await center.http('GET', '/im/v1/agents/global/work/sessions/sess-node-2/turns/t2/items/tool%3Ac-new', undefined, center.tokens.alice);

    expect(r1.status).toBe(200);
    expect(r1.body.payload.output).toBe('FROM_NODE_1');
    expect(r2.status).toBe(200);
    expect(r2.body.payload.output).toBe('FROM_NODE_2');
    expect(hits).toEqual(['node1:sess-node-1', 'node2:sess-node-2']);
  }, 20_000);

  test('respects IM_WORK_EDGE_RELAY=0 kill-switch by serving IM local skeleton without querying online Node', async () => {
    process.env.IM_WORK_EDGE_RELAY = '0';
    const center = await start();
    let queried = false;
    const node = await registerEdgeRelayNode(center, 'killswitch-node', ['global'], () => {
      queried = true;
      return { ok: true, data: {} };
    });
    await node.frames.send('agent.session.ensure', {
      node_id: node.node, agent_id: 'global', session_id: 'ks-main', request_id: 'ens-ks',
    });
    await node.frames.send('agent.work.append', {
      node_id: node.node, journal_id: 'j-ks', from_seq: 1,
      events: [
        { seq: 1, event_id: 'ks-1', root_agent_id: 'global', session_id: 'ks-main', type: 'session_registered', payload: { scope: 'global_main' } },
        { seq: 2, event_id: 'ks-2', root_agent_id: 'global', session_id: 'ks-main', turn_id: 't1', type: 'turn_started', payload: { origin: 'inbox' } },
        { seq: 3, event_id: 'ks-3', root_agent_id: 'global', session_id: 'ks-main', turn_id: 't1', type: 'tool_end', payload: { call_id: 'c1', name: 'bash', arguments: { command: 'echo ok', huge: 'Z'.repeat(8000) } } },
        { seq: 4, event_id: 'ks-4', root_agent_id: 'global', session_id: 'ks-main', turn_id: 't1', type: 'turn_end', payload: { completed: true } },
      ],
    });
    const res = await center.http('GET', '/im/v1/agents/global/work/sessions/ks-main/turns/t1/items/tool%3Ac1', undefined, center.tokens.alice);
    expect(res.status).toBe(200);
    expect(queried).toBe(false);
    expect(res.body.offline_detail_omitted).toBe(true);
    expect(res.body.detail_source).toBe('im_skeleton');
  }, 20_000);

  test('falls back to IM turns for an IM-only historical session when online Node does not have that session', async () => {
    const center = await start();
    const inbox = new InboxStore(':memory:');
    cleanups.push(() => inbox.close());
    const node = await registerEdgeRelayNode(center, 'hist-node', ['global'], payload =>
      inbox.workStore.query(payload as any),
    );
    await node.frames.send('agent.work.append', {
      node_id: node.node, journal_id: 'historical', from_seq: 1,
      events: [
        { seq: 1, event_id: 'h-1', root_agent_id: 'global', session_id: 'hist-sess', type: 'session_registered', payload: { scope: 'global_main' } },
        { seq: 2, event_id: 'h-2', root_agent_id: 'global', session_id: 'hist-sess', turn_id: 't-hist', type: 'turn_started', payload: { origin: 'inbox' } },
        { seq: 3, event_id: 'h-3', root_agent_id: 'global', session_id: 'hist-sess', turn_id: 't-hist', type: 'permission_request', payload: { request_id: 'p1', options: [{ id: 'allow_once' }] } },
      ],
    });
    const res = await center.http('GET', '/im/v1/agents/global/work/sessions/hist-sess/turns', undefined, center.tokens.alice);
    expect(res.status).toBe(200);
    expect(res.body.turns).toHaveLength(1);
    expect(res.body.turns[0].items[0].item_id).toBe('permission:p1');
  }, 20_000);
});

test('online combined Work carries historical Dreaming capabilities across the node RPC', async () => {
  const center = await start();
  const inbox = new InboxStore(':memory:');
  cleanups.push(() => inbox.close());
  const node = await registerEdgeRelayNode(center, 'edge-dream', ['global'], payload => inbox.workStore.query(payload as any));
  await node.frames.send('agent.session.ensure', {
    node_id:node.node,agent_id:'global',session_id:'current',request_id:'ensure',
  });
  const common = {root_agent_id:'global', observed_at:new Date().toISOString()};
  for (const session_id of ['previous','current']) {
    const child = session_id+'-dream';
    inbox.append({...common, session_id, event_id:session_id, type:'session_registered', payload:{
      scope:'global_main', ...(session_id === 'previous' ? {runtime:'dsh',retired:true,retired_reason:'runtime_switch'} :
        {runtime:'codex',supersedes_session_id:'previous'}),
    }});
    inbox.append({...common, session_id, event_id:'link-'+child, type:'session_linked', payload:{
      parent_session_id:session_id,child_session_id:child,maintenance_kind:'dreaming',maintenance_stage:'extract',
    }});
    inbox.append({...common, session_id:child, event_id:child, turn_id:child, type:'turn_started', payload:{origin:'dreaming'}});
  }
  const response = await center.http('GET','/im/v1/agents/global/work?view=summary&catalog=separate&timeline=combined',undefined,center.tokens.alice);
  expect(response.body).toMatchObject({detail_source:'node',turns:[
    {session_id:'current-dream',native_trajectory_supported:false},
    {session_id:'previous-dream',native_trajectory_supported:true},
  ]});
});
