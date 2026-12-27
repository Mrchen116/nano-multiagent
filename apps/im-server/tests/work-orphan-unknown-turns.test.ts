import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { createServer } from '../src/server.js';
import { digest } from '../src/identity.js';
import { ORPHAN_UNKNOWN_TURN_TTL_MS, WorkRecords } from '../src/work-records.js';
import type { Connection } from '../src/gateway.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setupServer(agentId = 'agent-a') {
  const dir = mkdtempSync(join(tmpdir(), 'im-work-orphan-'));
  const dbPath = join(dir, 'im.db');
  const app = await createServer({ dbPath, publicUrl: 'http://127.0.0.1:0' });
  cleanups.push(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const db = app.im.db;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO users(id,username,display_name,owner_id,membership_status,created_at) VALUES('u-owner','owner','Owner','owner-1','active',?)`,
  ).run(nowIso);
  db.prepare(
    `INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version,created_at) VALUES('node-1','owner-1','Node 1','online',?,1,'1.0.0',?)`,
  ).run(nowIso, nowIso);
  db.prepare(
    `INSERT INTO node_binding_state(node_id,node_epoch,runtime_token_hash,owner_id) VALUES('node-1',1,?,'owner-1')`,
  ).run(digest('token-1'));
  db.prepare(
    `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at) VALUES(?,'owner-1','node-1',?,'global',?,?)`,
  ).run(agentId, agentId, nowIso, nowIso);
  app.im.messaging.agentUser(agentId);

  const registerConn = (nodeEpoch: number, token: string, nodeId = 'node-1', ownerId = 'owner-1'): Connection => {
    const conn = {
      node_id: nodeId,
      owner_id: ownerId,
      node_epoch: nodeEpoch,
      token,
      connectedAt: Date.now(),
      lastSeen: Date.now(),
      workEdgeRelay: true,
      socket: { readyState: 1, bufferedAmount: 0, send() {}, close() {} },
    } as unknown as Connection;
    app.im.gateway.nodes.set(nodeId, conn);
    return conn;
  };

  const rebindNodeEpoch = (nextEpoch: number, nextToken: string, nodeId = 'node-1') => {
    db.prepare('UPDATE node_binding_state SET node_epoch=?, runtime_token_hash=? WHERE node_id=?')
      .run(nextEpoch, digest(nextToken), nodeId);
    return registerConn(nextEpoch, nextToken, nodeId);
  };

  const postBatch = (journal: string, from_seq: number, events: unknown[], token = 'token-1', headers: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url: `/im/v1/gateway/work-sync/journals/${journal}/events`,
      headers: { authorization: `Bearer ${token}`, ...headers },
      payload: { from_seq, events },
    });

  const getCursor = (journal: string, token: string, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'GET',
      url: `/im/v1/gateway/work-sync/journals/${journal}`,
      headers: { authorization: `Bearer ${token}`, ...headers },
    });

  const simulateImRestart = () => {
    // Re-running WorkRecords constructor reproduces the exact IM restart downgrade to 'unknown'.
    new WorkRecords(db);
  };

  return { app, db, dbPath, registerConn, rebindNodeEpoch, postBatch, getCursor, simulateImRestart };
}

function getTurn(db: import('node:sqlite').DatabaseSync, sessionId: string, turnId: string) {
  const row = db.prepare('SELECT payload FROM agent_work_turns WHERE session_id=? AND turn_id=?').get(sessionId, turnId) as { payload: string } | undefined;
  return row ? (JSON.parse(row.payload) as Record<string, unknown>) : undefined;
}

function getSessionPayload(db: import('node:sqlite').DatabaseSync, sessionId: string) {
  const row = db.prepare('SELECT payload FROM agent_work_sessions WHERE session_id=?').get(sessionId) as { payload: string } | undefined;
  return row ? (JSON.parse(row.payload) as Record<string, unknown>) : undefined;
}

describe('orphan unknown work turn closure', () => {
  test('closes old-epoch unknown main and one-shot subagent turns once new epoch reaches current, restoring activity counts and ring-buffer eviction', async () => {
    const { app, db, registerConn, rebindNodeEpoch, postBatch, getCursor, simulateImRestart } = await setupServer('agent-a');
    registerConn(1, 'token-1');
    const baseMs = Date.now() - 60_000;
    const ts = (offsetSec: number) => new Date(baseMs + offsetSec * 1000).toISOString();

    let seq = 1;
    const initial = [
      { seq: seq++, event_id: 'reg-main', root_agent_id: 'agent-a', session_id: 'main', type: 'session_registered', observed_at: ts(0), payload: { scope: 'global_main' } },
      { seq: seq++, event_id: 'main-start', root_agent_id: 'agent-a', session_id: 'main', turn_id: 'main-t1', type: 'turn_started', observed_at: ts(1), payload: { origin: 'inbox', started_at: ts(1) } },
      { seq: seq++, event_id: 'oneshot-reg', root_agent_id: 'agent-a', session_id: 'oneshot-1', type: 'session_registered', observed_at: ts(2), payload: { scope: 'subagent', parent_session_id: 'main', child_agent_id: 'oneshot-agent-1', title: 'One-shot helper' } },
      { seq: seq++, event_id: 'oneshot-start', root_agent_id: 'agent-a', session_id: 'oneshot-1', turn_id: 'o-t1', type: 'turn_started', observed_at: ts(3), payload: { origin: 'subagent', started_at: ts(3) } },
    ];
    expect((await postBatch('j-1', 1, initial)).statusCode).toBe(200);
    expect(getTurn(db, 'main', 'main-t1')?.node_epoch).toBe(1);
    expect(getTurn(db, 'oneshot-1', 'o-t1')?.node_epoch).toBe(1);

    // IM restarts: both active turns downgrade to 'unknown' and block activity counts.
    simulateImRestart();
    expect(getTurn(db, 'main', 'main-t1')?.status).toBe('unknown');
    expect(getTurn(db, 'oneshot-1', 'o-t1')?.status).toBe('unknown');
    expect((db.prepare("SELECT COUNT(*) n FROM agent_work_active_turns WHERE status='unknown'").get() as { n: number }).n).toBe(2);

    // Node rebinds to epoch 2 and reconnects.
    rebindNodeEpoch(2, 'token-2');

    // While still catching up, neither turn may be closed prematurely, and a backlog tool_end must not overwrite node_epoch=1.
    const backlogTool = {
      seq: seq++, event_id: 'oneshot-tool', root_agent_id: 'agent-a', session_id: 'oneshot-1', turn_id: 'o-t1',
      type: 'tool_end', observed_at: ts(4), payload: { call_id: 'c1', name: 'read', presentation: { summary: 'done' } },
    };
    const rCatchUp = await postBatch('j-1', backlogTool.seq, [backlogTool], 'token-2', {
      'x-work-produced-seq': String(backlogTool.seq + 1),
      'x-work-processing-pending': 'true',
    });
    expect(rCatchUp.statusCode, rCatchUp.body).toBe(200);
    expect(getTurn(db, 'oneshot-1', 'o-t1')?.node_epoch).toBe(1);
    expect(getTurn(db, 'oneshot-1', 'o-t1')?.status).toBe('unknown');
    expect(getTurn(db, 'main', 'main-t1')?.status).toBe('unknown');

    // Even main_only readiness must NOT close the child's unknown turn.
    const readyMainOnly = Buffer.from(JSON.stringify({ 'agent-a': { main: backlogTool.seq } })).toString('base64url');
    const rMainOnly = await getCursor('j-1', 'token-2', {
      'x-work-produced-seq': String(backlogTool.seq + 1),
      'x-work-processing-pending': 'true',
      'x-work-ready-agents': readyMainOnly,
    });
    expect(rMainOnly.statusCode).toBe(200);
    expect(getTurn(db, 'main', 'main-t1')?.status).toBe('unknown');
    expect(getTurn(db, 'oneshot-1', 'o-t1')?.status).toBe('unknown');
    expect(app.im.gateway.work.activity('agent-a', 'node-1', '', 12, true)).toMatchObject({
      record_sync_state: 'catching_up',
      running_count: null,
      waiting_permission_count: null,
    });

    // Add 25 completed main turns so ring-buffer eviction can verify the closed orphan stops occupying a protected slot.
    const moreMain: unknown[] = [];
    for (let i = 2; i <= 26; i++) {
      const s = seq++;
      moreMain.push({ seq: s, event_id: `m-${i}-s`, root_agent_id: 'agent-a', session_id: 'main', turn_id: `main-t${i}`, type: 'turn_started', observed_at: ts(10 + i), payload: { origin: 'inbox', started_at: ts(10 + i) } });
      const e = seq++;
      moreMain.push({ seq: e, event_id: `m-${i}-e`, root_agent_id: 'agent-a', session_id: 'main', turn_id: `main-t${i}`, type: 'turn_end', observed_at: ts(10 + i), payload: { completed: true, finished_at: ts(10 + i) } });
    }
    expect((await postBatch('j-1', backlogTool.seq + 1, moreMain, 'token-2', {
      'x-work-produced-seq': String(seq),
      'x-work-processing-pending': 'true',
    })).statusCode).toBe(200);

    // Confirm sync has NOT yet reached current -> orphan turns are still protected in active_turns & main_turns.
    expect(getTurn(db, 'main', 'main-t1')?.status).toBe('unknown');
    expect(getTurn(db, 'oneshot-1', 'o-t1')?.status).toBe('unknown');

    // Sync now catches up to 'current' via cursor progress report (no /activity poll required first).
    const rCurrent = await getCursor('j-1', 'token-2', {
      'x-work-produced-seq': String(seq - 1),
      'x-work-processing-pending': 'false',
    });
    expect(rCurrent.statusCode).toBe(200);

    // Both old-epoch unknown turns closed to 'interrupted' and were removed from active_turns.
    expect((db.prepare("SELECT COUNT(*) n FROM agent_work_active_turns").get() as { n: number }).n).toBe(0);
    expect(getTurn(db, 'main', 'main-t1')?.status).toBe('interrupted');
    const oneshotTurn = getTurn(db, 'oneshot-1', 'o-t1');
    expect(oneshotTurn?.status).toBe('interrupted');
    expect(typeof oneshotTurn?.finished_at).toBe('string');
    expect(getSessionPayload(db, 'oneshot-1')?.latest_turn_status).toBe('interrupted');
    expect(db.prepare("SELECT ended_turns, reported_turns FROM agent_work_lifetime_usage WHERE root_agent_id='agent-a' AND session_id='oneshot-1'").get())
      .toEqual({ ended_turns: 1, reported_turns: 0 });

    // Once one more main turn arrives, the formerly protected orphan main-t1 is evicted cleanly under the 20-turn cap.
    expect((await postBatch('j-1', seq, [
      { seq: seq++, event_id: 'm-27-s', root_agent_id: 'agent-a', session_id: 'main', turn_id: 'main-t27', type: 'turn_started', observed_at: ts(40), payload: { origin: 'inbox', started_at: ts(40) } },
      { seq: seq++, event_id: 'm-27-e', root_agent_id: 'agent-a', session_id: 'main', turn_id: 'main-t27', type: 'turn_end', observed_at: ts(41), payload: { completed: true, finished_at: ts(41) } },
    ], 'token-2', {
      'x-work-produced-seq': String(seq - 1),
      'x-work-processing-pending': 'false',
    })).statusCode).toBe(200);
    expect(getTurn(db, 'main', 'main-t1')).toBeUndefined();
    expect((db.prepare("SELECT COUNT(*) n FROM agent_work_turns WHERE session_id='main'").get() as { n: number }).n).toBe(20);

    // /activity returns numeric counts instead of null, and /work hides internal node_epoch/last_progress_at fields.
    const act = app.im.gateway.work.activity('agent-a', 'node-1', '', 12, true);
    expect(act).toMatchObject({
      record_sync_state: 'current',
      main_execution: 'idle',
      running_count: 0,
      waiting_permission_count: 0,
    });
    const childTurns = app.im.gateway.work.turns('agent-a', 'oneshot-1');
    expect(childTurns.turns[0]).toMatchObject({ turn_id: 'o-t1', status: 'interrupted' });
    expect(childTurns.turns[0]).not.toHaveProperty('node_epoch');
    expect(childTurns.turns[0]).not.toHaveProperty('last_progress_at');
  });

  test('does not prematurely close during catching_up so a delayed real turn_end wins', async () => {
    const { app, db, registerConn, rebindNodeEpoch, postBatch, getCursor, simulateImRestart } = await setupServer('agent-b');
    registerConn(1, 'token-1');
    const ts = (offsetSec: number) => new Date(Date.now() - 30_000 + offsetSec * 1000).toISOString();

    expect((await postBatch('j-2', 1, [
      { seq: 1, event_id: 'b-reg', root_agent_id: 'agent-b', session_id: 'main-b', type: 'session_registered', observed_at: ts(0), payload: { scope: 'global_main' } },
      { seq: 2, event_id: 'b-child-reg', root_agent_id: 'agent-b', session_id: 'child-b', type: 'session_registered', observed_at: ts(1), payload: { scope: 'subagent', parent_session_id: 'main-b', child_agent_id: 'oneshot-b' } },
      { seq: 3, event_id: 'b-child-start', root_agent_id: 'agent-b', session_id: 'child-b', turn_id: 'cb-t1', type: 'turn_started', observed_at: ts(2), payload: { origin: 'subagent', started_at: ts(2) } },
    ])).statusCode).toBe(200);

    simulateImRestart();
    expect(getTurn(db, 'child-b', 'cb-t1')?.status).toBe('unknown');

    rebindNodeEpoch(2, 'token-2');
    // Report catching_up (through=3 < produced=4) before delayed turn_end arrives.
    expect((await getCursor('j-2', 'token-2', {
      'x-work-produced-seq': '4',
      'x-work-processing-pending': 'true',
    })).statusCode).toBe(200);
    expect(getTurn(db, 'child-b', 'cb-t1')?.status).toBe('unknown');

    // Delayed real turn_end arrives and reports current in the same request -> 'completed' must win!
    const rEnd = await postBatch('j-2', 4, [
      { seq: 4, event_id: 'b-child-end', root_agent_id: 'agent-b', session_id: 'child-b', turn_id: 'cb-t1', type: 'turn_end', observed_at: ts(5), payload: { completed: true, finished_at: ts(5), usage: { total_tokens: 120 } } },
    ], 'token-2', {
      'x-work-produced-seq': '4',
      'x-work-processing-pending': 'false',
    });
    expect(rEnd.statusCode, rEnd.body).toBe(200);
    expect(getTurn(db, 'child-b', 'cb-t1')).toMatchObject({ status: 'completed', usage: { total_tokens: 120 } });
    expect(getSessionPayload(db, 'child-b')?.latest_turn_status).toBe('completed');
    expect(app.im.gateway.work.activity('agent-b', 'node-1', '', 12, true)).toMatchObject({
      running_count: 0,
      waiting_permission_count: 0,
    });
  });

  test('does not close same-epoch unknown turns before TTL, and closes TTL-expired legacy/offline/same-epoch orphans', async () => {
    const { app, db, registerConn, rebindNodeEpoch, postBatch, getCursor, simulateImRestart } = await setupServer('agent-c');
    registerConn(1, 'token-1');
    const nowMs = Date.now();
    const recentIso = new Date(nowMs - 60 * 60 * 1000).toISOString(); // 1h ago
    const oldStartIso = new Date(nowMs - (ORPHAN_UNKNOWN_TURN_TTL_MS + 2 * 3600_000)).toISOString(); // 26h ago

    expect((await postBatch('j-3', 1, [
      { seq: 1, event_id: 'c-reg', root_agent_id: 'agent-c', session_id: 'main-c', type: 'session_registered', observed_at: oldStartIso, payload: { scope: 'global_main' } },
      // Same-epoch recent turn: must survive current sync on epoch 1.
      { seq: 2, event_id: 'c-recent-start', root_agent_id: 'agent-c', session_id: 'main-c', turn_id: 't-recent', type: 'turn_started', observed_at: oldStartIso, payload: { origin: 'inbox', started_at: oldStartIso } },
      // Progress event 1h ago refreshes last_progress_at so TTL counts from last progress, not started_at.
      { seq: 3, event_id: 'c-recent-tool', root_agent_id: 'agent-c', session_id: 'main-c', turn_id: 't-recent', type: 'tool_end', observed_at: recentIso, payload: { call_id: 'c-r', name: 'bash', presentation: { summary: 'ok' } } },
    ])).statusCode).toBe(200);

    // Insert a legacy unknown subagent turn missing node_epoch (< 24h) and an expired legacy unknown subagent turn (> 24h).
    db.prepare(`INSERT INTO agent_work_sessions VALUES('legacy-fresh','agent-c','node-1','subagent','main-c',?)`)
      .run(JSON.stringify({ scope: 'subagent', parent_session_id: 'main-c', child_agent_id: 'legacy-fresh', has_turns: true, latest_turn_id: 'lf-1', latest_turn_status: 'unknown', latest_turn_seq: 10 }));
    db.prepare(`INSERT INTO agent_work_turns VALUES('legacy-fresh','lf-1',10,?)`)
      .run(JSON.stringify({ session_id: 'legacy-fresh', turn_id: 'lf-1', status: 'unknown', usage: null, source_refs: [], started_at: recentIso }));

    db.prepare(`INSERT INTO agent_work_sessions VALUES('legacy-old','agent-c','node-1','subagent','main-c',?)`)
      .run(JSON.stringify({ scope: 'subagent', parent_session_id: 'main-c', child_agent_id: 'legacy-old', has_turns: true, latest_turn_id: 'lo-1', latest_turn_status: 'unknown', latest_turn_seq: 11 }));
    db.prepare(`INSERT INTO agent_work_turns VALUES('legacy-old','lo-1',11,?)`)
      .run(JSON.stringify({ session_id: 'legacy-old', turn_id: 'lo-1', status: 'unknown', usage: null, source_refs: [], started_at: oldStartIso }));

    // Bare legacy row lacking any timestamp or event row.
    db.prepare(`INSERT INTO agent_work_sessions VALUES('legacy-bare','agent-c','node-1','subagent','main-c',?)`)
      .run(JSON.stringify({ scope: 'subagent', parent_session_id: 'main-c', child_agent_id: 'legacy-bare', has_turns: true, latest_turn_id: 'lb-1', latest_turn_status: 'unknown', latest_turn_seq: 12 }));
    db.prepare(`INSERT INTO agent_work_turns VALUES('legacy-bare','lb-1',12,?)`)
      .run(JSON.stringify({ session_id: 'legacy-bare', turn_id: 'lb-1', status: 'unknown', usage: null, source_refs: [] }));

    simulateImRestart();

    // Same epoch (1) at current sync must NOT close t-recent or legacy-fresh, while legacy-old (>24h) closes.
    expect((await getCursor('j-3', 'token-1', { 'x-work-produced-seq': '3', 'x-work-processing-pending': 'false' })).statusCode).toBe(200);
    expect(getTurn(db, 'main-c', 't-recent')?.status).toBe('unknown');
    expect(getTurn(db, 'legacy-fresh', 'lf-1')?.status).toBe('unknown');
    expect(getTurn(db, 'legacy-bare', 'lb-1')?.status).toBe('unknown');
    expect(typeof getTurn(db, 'legacy-bare', 'lb-1')?.last_progress_at).toBe('string');
    expect(getTurn(db, 'legacy-old', 'lo-1')?.status).toBe('interrupted');
    expect(getSessionPayload(db, 'legacy-old')?.latest_turn_status).toBe('interrupted');

    // Even rebinding to epoch 2 and reaching current must NOT prematurely close legacy-fresh (missing node_epoch, <24h).
    rebindNodeEpoch(2, 'token-2');
    expect((await getCursor('j-3', 'token-2', { 'x-work-produced-seq': '3', 'x-work-processing-pending': 'false' })).statusCode).toBe(200);
    expect(getTurn(db, 'main-c', 't-recent')?.status).toBe('interrupted'); // epoch 1 < 2 closes!
    expect(getTurn(db, 'legacy-fresh', 'lf-1')?.status).toBe('unknown'); // missing node_epoch waits for TTL!
    expect(getTurn(db, 'legacy-bare', 'lb-1')?.status).toBe('unknown');

    // After TTL elapses (even while offline), pruneAgentRingBuffer closes legacy-fresh & legacy-bare.
    app.im.gateway.nodes.clear();
    app.im.gateway.work.pruneAgentRingBuffer('agent-c', { nowMs: nowMs + ORPHAN_UNKNOWN_TURN_TTL_MS + 60_000 });
    expect(getTurn(db, 'legacy-fresh', 'lf-1')?.status).toBe('interrupted');
    expect(getTurn(db, 'legacy-bare', 'lb-1')?.status).toBe('interrupted');
    expect((db.prepare("SELECT COUNT(*) n FROM agent_work_active_turns").get() as { n: number }).n).toBe(0);

    // Late real turn_end arriving after TTL closure updates status and usage without double-counting ended_turns.
    const lateEnd = await postBatch('j-3', 4, [
      { seq: 4, event_id: 'c-late-end', root_agent_id: 'agent-c', session_id: 'legacy-fresh', turn_id: 'lf-1', type: 'turn_end', observed_at: new Date(nowMs).toISOString(), payload: { completed: true, finished_at: new Date(nowMs).toISOString(), usage: { total_tokens: 42 } } },
    ], 'token-2');
    expect(lateEnd.statusCode, lateEnd.body).toBe(200);
    expect(getTurn(db, 'legacy-fresh', 'lf-1')).toMatchObject({ status: 'completed', usage: { total_tokens: 42 } });
    expect(db.prepare("SELECT ended_turns, reported_turns, total_tokens FROM agent_work_lifetime_usage WHERE root_agent_id='agent-c' AND session_id='legacy-fresh'").get())
      .toEqual({ ended_turns: 1, reported_turns: 1, total_tokens: 42 });
  });

  test('does not overwrite a newer session turn status and isolates epoch closure per node', async () => {
    const { app, db, registerConn } = await setupServer('agent-d');
    const nowIso = new Date().toISOString();
    const oldIso = new Date(Date.now() - (ORPHAN_UNKNOWN_TURN_TTL_MS + 60_000)).toISOString();

    db.prepare(`INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version,created_at) VALUES('node-2','owner-1','Node 2','online',?,0,'1.0.0',?)`).run(nowIso, nowIso);
    db.prepare(`INSERT INTO node_binding_state(node_id,node_epoch,runtime_token_hash,owner_id) VALUES('node-2',9,?,'owner-1')`).run(digest('token-node-2'));
    registerConn(9, 'token-node-2', 'node-2');

    db.prepare(`INSERT INTO agent_work_sessions VALUES('s-node1','agent-d','node-1','subagent',NULL,?)`)
      .run(JSON.stringify({ scope: 'subagent', child_agent_id: 'd-1', has_turns: true, latest_turn_id: 't-new', latest_turn_status: 'completed', latest_turn_seq: 2 }));
    db.prepare(`INSERT INTO agent_work_turns VALUES('s-node1','t-old',1,?)`)
      .run(JSON.stringify({ session_id: 's-node1', turn_id: 't-old', status: 'unknown', node_epoch: 1, usage: null, source_refs: [], started_at: nowIso }));
    db.prepare(`INSERT INTO agent_work_turns VALUES('s-node1','t-new',2,?)`)
      .run(JSON.stringify({ session_id: 's-node1', turn_id: 't-new', status: 'completed', node_epoch: 1, usage: null, source_refs: [], started_at: nowIso, finished_at: nowIso }));

    // Node 2 catching up at epoch 9 must NOT close node-1's epoch-1 unknown turn.
    app.im.gateway.work['records'].closeOrphanUnknownTurns({ root: 'agent-d', node: 'node-2', currentEpoch: 9 });
    expect(getTurn(db, 's-node1', 't-old')?.status).toBe('unknown');

    // Node 1 catching up at epoch 2 closes t-old without overwriting s-node1's newer latest_turn_status='completed'.
    app.im.gateway.work['records'].closeOrphanUnknownTurns({ root: 'agent-d', node: 'node-1', currentEpoch: 2 });
    expect(getTurn(db, 's-node1', 't-old')?.status).toBe('interrupted');
    expect(getSessionPayload(db, 's-node1')?.latest_turn_status).toBe('completed');

    // Also confirm read-only work.activity() / work.view() close eligible orphans and push agent.work.updated.
    const notified: Array<Record<string, unknown>> = [];
    db.prepare(`UPDATE users SET password_hash='test-hash' WHERE id='u-owner'`).run();
    const ownerEpoch = (db.prepare(`SELECT auth_epoch FROM users WHERE id='u-owner'`).get() as { auth_epoch: number }).auth_epoch;
    db.prepare(`INSERT INTO auth_sessions(session_id,user_id,epoch,refresh_hash,expires_at,revoked) VALUES('sess-owner','u-owner',?,'hash',?,0)`)
      .run(ownerEpoch, Math.floor(Date.now() / 1000) + 3600);
    const browserUser = {
      userId: 'u-owner',
      sessionId: 'sess-owner',
      ready: true,
      cursor: 0,
      socket: { readyState: 1, bufferedAmount: 0, send: (raw: string) => notified.push(JSON.parse(raw)), close() {} },
    };
    app.im.gateway.browsers.add(browserUser as any);
    try {
      db.prepare(`INSERT INTO agent_work_sessions VALUES('s-read-exp','agent-d','node-1','subagent',NULL,?)`)
        .run(JSON.stringify({ scope: 'subagent', child_agent_id: 'd-read-exp', has_turns: true, latest_turn_id: 't-read-exp', latest_turn_status: 'unknown', latest_turn_seq: 4 }));
      db.prepare(`INSERT INTO agent_work_turns VALUES('s-read-exp','t-read-exp',4,?)`)
        .run(JSON.stringify({ session_id: 's-read-exp', turn_id: 't-read-exp', status: 'unknown', usage: null, source_refs: [], started_at: oldIso }));
      app.im.gateway.work.activity('agent-d', 'node-1', '', 12, true);
      expect(getTurn(db, 's-read-exp', 't-read-exp')?.status).toBe('interrupted');
      expect(notified.some(frame => frame.event_type === 'agent.work.updated' && (frame.data as Record<string, unknown>)?.readiness_changed === true)).toBe(true);

      notified.length = 0;
      db.prepare(`INSERT INTO agent_work_sessions VALUES('s-view-exp','agent-d','node-1','subagent',NULL,?)`)
        .run(JSON.stringify({ scope: 'subagent', child_agent_id: 'd-view-exp', has_turns: true, latest_turn_id: 't-view-exp', latest_turn_status: 'unknown', latest_turn_seq: 5 }));
      db.prepare(`INSERT INTO agent_work_turns VALUES('s-view-exp','t-view-exp',5,?)`)
        .run(JSON.stringify({ session_id: 's-view-exp', turn_id: 't-view-exp', status: 'unknown', usage: null, source_refs: [], started_at: 'not-a-date' }));
      app.im.gateway.work.view('agent-d', undefined, 10, true, undefined, false, undefined, true);
      // Invalid non-null timestamp is anchored on first pass instead of closing immediately.
      expect(getTurn(db, 's-view-exp', 't-view-exp')?.status).toBe('unknown');
      expect(typeof getTurn(db, 's-view-exp', 't-view-exp')?.last_progress_at).toBe('string');
      expect(notified).toHaveLength(0);
    } finally {
      app.im.gateway.browsers.delete(browserUser as any);
    }

    // slimLegacyBatch must NOT starve expired unknown rows behind >= 50 unexpired unknown rows (nor <= 30 turns).
    for (let i = 0; i < 60; i++) {
      const sid = `s-fresh-${i}`;
      const tid = `t-fresh-${i}`;
      db.prepare(`INSERT INTO agent_work_sessions VALUES(?,'agent-d','node-1','subagent',NULL,?)`)
        .run(sid, JSON.stringify({ scope: 'subagent', child_agent_id: `d-fresh-${i}`, has_turns: true, latest_turn_id: tid, latest_turn_status: 'unknown', latest_turn_seq: 100 + i }));
      db.prepare(`INSERT INTO agent_work_turns VALUES(?,?,?,?)`)
        .run(sid, tid, 100 + i, JSON.stringify({ session_id: sid, turn_id: tid, status: 'unknown', usage: null, source_refs: [], started_at: nowIso }));
    }
    db.prepare(`INSERT INTO agent_work_sessions VALUES('s-slim','agent-d','node-1','subagent',NULL,?)`)
      .run(JSON.stringify({ scope: 'subagent', child_agent_id: 'd-2', has_turns: true, latest_turn_id: 't-exp', latest_turn_status: 'unknown', latest_turn_seq: 200 }));
    db.prepare(`INSERT INTO agent_work_turns VALUES('s-slim','t-exp',200,?)`)
      .run(JSON.stringify({ session_id: 's-slim', turn_id: 't-exp', status: 'unknown', usage: null, source_refs: [], started_at: oldIso }));
    expect(app.im.gateway.work.slimLegacyBatch(10)).toBeGreaterThanOrEqual(1);
    // s-slim was closed to 'interrupted' (updating session metadata & active_turns), then evicted under the 30-turn cap.
    expect((db.prepare("SELECT COUNT(*) n FROM agent_work_active_turns WHERE session_id='s-slim'").get() as { n: number }).n).toBe(0);
    expect(getTurn(db, 's-slim', 't-exp')).toBeUndefined();
    expect(getSessionPayload(db, 's-slim')).toMatchObject({ latest_turn_status: 'interrupted', evicted_turns: true });
    expect(getTurn(db, 's-fresh-0', 't-fresh-0')?.status).toBe('unknown');
  });
});
