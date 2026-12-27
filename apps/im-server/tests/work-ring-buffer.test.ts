import {seedDatabaseFile} from './helpers/database-file.js';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { workSyncLimits } from '@nano/product-contracts';
import { skeletonizeWorkEventForSync } from '@nano/product-contracts/work-payload-bounds';
import { workHttp } from '@nano/product-contracts/im-work-http';
import { createServer } from '../src/server.js';
import { digest } from '../src/identity.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setupServer(agentIds = ['agent-a']) {
  const dir = mkdtempSync(join(tmpdir(), 'im-work-ring-'));
  const app = await createServer({ dbPath: seedDatabaseFile(join(dir, 'im.db')), publicUrl: 'http://127.0.0.1:0' });
  cleanups.push(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const db = app.im.db;
  const now = '2026-04-01T00:00:00.000Z';
  db.prepare(`INSERT INTO users(id,username,display_name,owner_id,membership_status,created_at) VALUES('u-owner','owner','Owner','owner-1','active',?)`).run(now);
  db.prepare(`INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version,created_at) VALUES('node-1','owner-1','Node 1','online',?,?,?,?)`).run(now, agentIds.length, '1.0.0', now);
  db.prepare(`INSERT INTO node_binding_state(node_id,node_epoch,runtime_token_hash,owner_id) VALUES('node-1',1,?,'owner-1')`).run(digest('token-1'));
  for (const id of agentIds) {
    db.prepare(`INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at) VALUES(?,'owner-1','node-1',?,'global',?,?)`).run(id, id, now, now);
    app.im.messaging.agentUser(id);
  }
  const postBatch = (journal: string, from_seq: number, events: unknown[], token = 'token-1') =>
    app.inject({
      method: 'POST',
      url: `/im/v1/gateway/work-sync/journals/${journal}/events`,
      headers: { authorization: `Bearer ${token}` },
      payload: { from_seq, events },
    });
  return { app, db, postBatch };
}

function makeTurnEvents(
  root: string, session: string, turnId: string, startSeq: number,
  options: { observedAt?: string; toolSize?: number; usageTokens?: number; messageId?: string; skeleton?: boolean; origin?: string } = {},
) {
  const obs = options.observedAt ?? new Date().toISOString();
  const big = '日志输出数据'.repeat(Math.ceil((options.toolSize ?? 12_000) / 18));
  const raw = [
    { seq: startSeq, event_id: `${root}:${session}:${turnId}:start`, root_agent_id: root, session_id: session, turn_id: turnId, type: 'turn_started', observed_at: obs, payload: { origin: options.origin ?? 'inbox', started_at: obs } },
    { seq: startSeq + 1, event_id: `${root}:${session}:${turnId}:tool`, root_agent_id: root, session_id: session, turn_id: turnId, type: 'tool_end', observed_at: obs, payload: { call_id: `call-${turnId}`, name: 'bash', arguments: { command: 'cat huge.log', content: big }, presentation: { summary: `Done ${turnId}`, detail: { stdout: big } } } },
    ...(options.messageId ? [{ seq: startSeq + 2, event_id: `${root}:${session}:${turnId}:msg`, root_agent_id: root, session_id: session, turn_id: turnId, type: 'message_sent', observed_at: obs, payload: { message_id: options.messageId, conversation_id: 'conv-1', call_id: `call-${turnId}` } }] : []),
    { seq: startSeq + (options.messageId ? 3 : 2), event_id: `${root}:${session}:${turnId}:end`, root_agent_id: root, session_id: session, turn_id: turnId, type: 'turn_end', observed_at: obs, payload: { completed: true, finished_at: obs, ...(options.usageTokens !== undefined ? { usage: { total_tokens: options.usageTokens, prompt_tokens: options.usageTokens - 100, completion_tokens: 100 } } : {}) } },
  ];
  return options.skeleton ? raw.map(e => skeletonizeWorkEventForSync(e, sha256(JSON.stringify(e.payload)))) : raw;
}

describe('M2 IM Tier 2 skeleton ring buffer, canonical_seq, revisions & exemptions', () => {
  test('isolates per-Agent seq_offset across journal rollover and preserves Dreaming timeline order', async () => {
    const { app, db, postBatch } = await setupServer(['agent-a', 'agent-b']);
    const baseMs = Date.now() - 60_000;
    const ts = (offsetSec: number) => new Date(baseMs + offsetSec * 1000).toISOString();
    app.im.gateway.work.register('agent-a', 'main-a', 'node-1', { scope: 'global_main' });
    app.im.gateway.work.register('agent-b', 'main-b', 'node-1', { scope: 'global_main' });
    let seq = 1;
    const regA = { seq: seq++, event_id: 'reg-a', root_agent_id: 'agent-a', session_id: 'main-a', type: 'session_registered', observed_at: ts(0), payload: { scope: 'global_main' } };
    const regB = { seq: seq++, event_id: 'reg-b', root_agent_id: 'agent-b', session_id: 'main-b', type: 'session_registered', observed_at: ts(0), payload: { scope: 'global_main' } };
    const tA1 = makeTurnEvents('agent-a', 'main-a', 't-a-1', seq, { skeleton: true, observedAt: ts(1) });
    seq += tA1.length;
    const dreamLink = {
      seq: seq++, event_id: 'dream-link', root_agent_id: 'agent-a', session_id: 'main-a', type: 'session_linked',
      observed_at: ts(2),
      payload: { parent_session_id: 'main-a', child_session_id: 'dream-a', maintenance_kind: 'dreaming', maintenance_stage: 'extract', title: 'Dreaming' },
    };
    const dreamTurn = makeTurnEvents('agent-a', 'dream-a', 'd-1', seq, { skeleton: true, origin: 'dreaming', observedAt: ts(3) });
    seq += dreamTurn.length;
    const tA2 = makeTurnEvents('agent-a', 'main-a', 't-a-2', seq, { skeleton: true, observedAt: ts(4) });
    seq += tA2.length;
    const tB1 = makeTurnEvents('agent-b', 'main-b', 't-b-1', seq, { skeleton: true, observedAt: ts(5) });
    seq += tB1.length;

    const r1 = await postBatch('j-1', 1, [regA, regB, ...tA1, dreamLink, ...dreamTurn, ...tA2, ...tB1]);
    expect(r1.statusCode, r1.body).toBe(200);

    // Combined timeline orders t-a-2 > d-1 > t-a-1 in the unified canonical_seq space.
    const timeline = app.im.gateway.work.view('agent-a', undefined, 10, true, undefined, true, Number.MAX_SAFE_INTEGER);
    expect(timeline.turns.map(t => t.turn_id)).toEqual(['t-a-2', 'd-1', 't-a-1']);

    // Simulate journal rollover for agent-a (new journal j-2 starting at seq=1).
    const revBefore = app.im.gateway.work.revision('agent-a');
    const tA3 = makeTurnEvents('agent-a', 'main-a', 't-a-3', 1, { skeleton: true, observedAt: ts(10) });
    const r2 = await postBatch('j-2', 1, tA3);
    expect(r2.statusCode, r2.body).toBe(200);

    expect(app.im.gateway.work.revision('agent-a')).toBeGreaterThan(revBefore);
    expect(app.im.gateway.work.currentSeqOffset('agent-a', 'node-1', 'j-2')).toBe(revBefore);
    // Peer agent-b offset on j-1 remains 0 (zero cross-agent pollution).
    expect(app.im.gateway.work.currentSeqOffset('agent-b', 'node-1', 'j-1')).toBe(0);
    const timelineAfter = app.im.gateway.work.view('agent-a', undefined, 10, true, undefined, true, Number.MAX_SAFE_INTEGER);
    expect(timelineAfter.turns.map(t => t.turn_id)).toEqual(['t-a-3', 't-a-2', 'd-1', 't-a-1']);
    expect(db.prepare("SELECT COUNT(*) n FROM agent_work_journal_offsets WHERE root_agent_id='agent-a'").get()).toMatchObject({ n: 2 });
  });

  test('supports full<->skeleton idempotent retries via identity_sha256 and prunes work_sync_uploads to 200', async () => {
    const { app, db, postBatch } = await setupServer(['agent-a']);
    const reg = { seq: 1, event_id: 'e-1', root_agent_id: 'agent-a', session_id: 'main', type: 'session_registered', observed_at: '2026-04-15T10:00:00.000Z', payload: { scope: 'global_main' } };
    const fullTool = {
      seq: 2, event_id: 'e-2', root_agent_id: 'agent-a', session_id: 'main', turn_id: 't1', type: 'tool_end', observed_at: '2026-04-15T10:00:01.000Z',
      payload: { call_id: 'c1', name: 'bash', arguments: { command: 'echo hi', data: 'A'.repeat(10_000) }, presentation: { summary: 'ok', detail: { stdout: 'B'.repeat(10_000) } } },
    };
    const skeletonTool = skeletonizeWorkEventForSync(fullTool, sha256(JSON.stringify(fullTool.payload)));

    // Commit full event first, then retry with skeleton -> idempotent 200!
    expect((await postBatch('j-idem', 1, [reg, fullTool])).statusCode).toBe(200);
    expect((await postBatch('j-idem', 2, [skeletonTool])).statusCode).toBe(200);

    // Tampered skeleton with different content_sha256 -> 409 event_identity_conflict!
    const tampered = { ...skeletonTool, content_sha256: '0'.repeat(64) };
    expect((await postBatch('j-idem', 2, [tampered])).statusCode).toBe(409);

    // Commit skeleton first, then retry with full (batch AND chunked PUT part) -> idempotent 200!
    const fullTool3 = { ...fullTool, seq: 3, event_id: 'e-3', payload: { ...fullTool.payload, call_id: 'c2' } };
    const skelTool3 = skeletonizeWorkEventForSync(fullTool3, sha256(JSON.stringify(fullTool3.payload)));
    expect((await postBatch('j-idem', 3, [skelTool3])).statusCode).toBe(200);
    expect((await postBatch('j-idem', 3, [fullTool3])).statusCode).toBe(200);
    const fullBytes = Buffer.from(JSON.stringify(fullTool3));
    const chunkSize = 16 * 1024;
    const part0 = fullBytes.subarray(0, Math.min(chunkSize, fullBytes.length));
    const putPartRes = await app.inject({
      method: 'PUT',
      url: '/im/v1/gateway/work-sync/journals/j-idem/events/3/parts/0',
      headers: { authorization: 'Bearer token-1' },
      payload: {
        event_id: fullTool3.event_id,
        sha256: sha256(fullBytes.toString('utf8')),
        part_sha256: sha256(part0.toString('utf8')),
        total_bytes: fullBytes.length,
        total_parts: Math.ceil(fullBytes.length / chunkSize),
        data: part0.toString('base64'),
      },
    });
    expect(putPartRes.statusCode, putPartRes.body).toBe(200);
    // Tampered chunked retry against a full-committed event (seq=2) still rejects with 409!
    const badFullBytes = Buffer.from(JSON.stringify({ ...fullTool, payload: { call_id: 'tampered' } }));
    const badPart0 = badFullBytes.subarray(0, Math.min(chunkSize, badFullBytes.length));
    const badPutRes = await app.inject({
      method: 'PUT',
      url: '/im/v1/gateway/work-sync/journals/j-idem/events/2/parts/0',
      headers: { authorization: 'Bearer token-1' },
      payload: {
        event_id: fullTool.event_id,
        sha256: sha256(badFullBytes.toString('utf8')),
        part_sha256: sha256(badPart0.toString('utf8')),
        total_bytes: badFullBytes.length,
        total_parts: Math.ceil(badFullBytes.length / chunkSize),
        data: badPart0.toString('base64'),
      },
    });
    expect(badPutRes.statusCode).toBe(409);

    // Push 240 more small events and verify committed work_sync_uploads & work_sync_identities stay <= 200.
    for (let start = 4; start <= 240; start += 40) {
      const batch = Array.from({ length: 40 }, (_, i) => ({
        seq: start + i,
        event_id: `pad-${start + i}`,
        root_agent_id: 'agent-a',
        session_id: 'main',
        type: 'recording_degraded',
        observed_at: '2026-04-15T10:01:00.000Z',
        payload: { reason: 'pad' },
      }));
      expect((await postBatch('j-idem', start, batch)).statusCode).toBe(200);
    }
    const uploads = (db.prepare("SELECT COUNT(*) n FROM work_sync_uploads WHERE node_id='node-1' AND journal_id='j-idem' AND committed=1").get() as { n: number }).n;
    const ids = (db.prepare("SELECT COUNT(*) n FROM work_sync_identities WHERE node_id='node-1' AND journal_id='j-idem'").get() as { n: number }).n;
    expect(uploads).toBeLessThanOrEqual(200);
    expect(ids).toBeLessThanOrEqual(200);
  });

  test('enforces 20-turn ring buffer while preserving all 7 cross-feature invariants and valid offline schema', async () => {
    const { app, db, postBatch } = await setupServer(['agent-a']);
    const work = app.im.gateway.work;
    work.register('agent-a', 'main', 'node-1', { scope: 'global_main' });
    const baseMs = Date.now() - 300_000;
    const ts = (offsetSec: number) => new Date(baseMs + offsetSec * 1000).toISOString();
    let seq = 1;

    // Seed a direct conversation & unreplied human message linked to turn-1.
    db.prepare(`INSERT INTO conversations(id,type,title,created_at) VALUES('dm-1','direct','DM',?)`).run(ts(0));
    db.prepare(`INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('human-m1','dm-1','u-owner','user','hi','completed',?)`).run(ts(0));

    const reg = { seq: seq++, event_id: 'reg', root_agent_id: 'agent-a', session_id: 'main', type: 'session_registered', observed_at: ts(1), payload: { scope: 'global_main' } };
    expect((await postBatch('j-ring', 1, [reg])).statusCode).toBe(200);

    // Turn 1: has reply anchor 'reply-old', usage 500, and will be marked unreplied in direct_message_turns.
    const t1 = makeTurnEvents('agent-a', 'main', 'turn-1', seq, { skeleton: true, messageId: 'reply-old', usageTokens: 500, observedAt: ts(2) });
    expect((await postBatch('j-ring', seq, t1)).statusCode).toBe(200);
    seq += t1.length;
    db.prepare(`INSERT INTO direct_message_turns(message_id,session_id,turn_id,replied) VALUES('human-m1','main','turn-1',0)`).run();

    // Turn 2: has reply anchor 'reply-evicted' (replied, no special exemption -> will be evicted).
    const t2 = makeTurnEvents('agent-a', 'main', 'turn-2', seq, { skeleton: true, messageId: 'reply-evicted', observedAt: ts(3) });
    expect((await postBatch('j-ring', seq, t2)).statusCode).toBe(200);
    seq += t2.length;

    // Child subagent (unclassified, no child_agent_id) + child subagent with child_agent_id for delegation/links.
    const unclassifiedLink = {
      seq: seq++, event_id: 'unclass-link', root_agent_id: 'agent-a', session_id: 'main', type: 'session_linked',
      observed_at: ts(4),
      payload: { parent_session_id: 'main', child_session_id: 'child-unclass' },
    };
    const childReg = {
      seq: seq++, event_id: 'child-reg', root_agent_id: 'agent-a', session_id: 'child-1', type: 'session_registered',
      observed_at: ts(5),
      payload: { scope: 'subagent', parent_session_id: 'main', child_agent_id: 'worker-1', title: 'Subtask 1' },
    };
    const childLink = {
      seq: seq++, event_id: 'child-link', root_agent_id: 'agent-a', session_id: 'main', type: 'session_linked',
      observed_at: ts(6),
      payload: { parent_session_id: 'main', child_session_id: 'child-1', child_agent_id: 'worker-1', parent_tool_call_id: 'call-turn-25', child_turn_id: 'c-turn-1', title: 'Subtask 1' },
    };
    const unclassTurn = makeTurnEvents('agent-a', 'child-unclass', 'u-1', seq, { skeleton: true, observedAt: ts(7) });
    seq += unclassTurn.length;
    expect((await postBatch('j-ring', unclassifiedLink.seq, [unclassifiedLink, childReg, childLink, ...unclassTurn])).statusCode).toBe(200);

    // 8 turns on child-1 so older child turns get evicted (> 5 per child).
    for (let c = 1; c <= 8; c++) {
      const ct = makeTurnEvents('agent-a', 'child-1', `c-turn-${c}`, seq, { skeleton: true, observedAt: ts(10 + c) });
      expect((await postBatch('j-ring', seq, ct)).statusCode).toBe(200);
      seq += ct.length;
    }

    // 25 more main turns (turn-3..turn-27) + 1 active turn (turn-active) with permission request (exempt from skeletonization).
    for (let m = 3; m <= 27; m++) {
      const mt = makeTurnEvents('agent-a', 'main', `turn-${m}`, seq, { skeleton: true, observedAt: ts(30 + m) });
      expect((await postBatch('j-ring', seq, mt)).statusCode).toBe(200);
      seq += mt.length;
    }
    const activeEvents = [
      { seq: seq++, event_id: 'act-start', root_agent_id: 'agent-a', session_id: 'main', turn_id: 'turn-active', type: 'turn_started', observed_at: ts(100), payload: { origin: 'inbox', started_at: ts(100) } },
      {
        seq: seq++, event_id: 'act-perm', root_agent_id: 'agent-a', session_id: 'main', turn_id: 'turn-active', type: 'permission_request', observed_at: ts(101),
        payload: { request_id: 'perm-1', lifecycle_revision: 1, title: 'Approve bash', options: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }] },
      },
    ];
    expect((await postBatch('j-ring', activeEvents[0]!.seq, activeEvents)).statusCode).toBe(200);

    // 1) Ring buffer caps main & child turns while protecting active turn, unreplied DM turn-1, and latest usage turn.
    const mainTurns = (db.prepare("SELECT turn_id FROM agent_work_turns WHERE session_id='main'").all() as { turn_id: string }[]).map(r => r.turn_id);
    expect(mainTurns).toContain('turn-active');
    expect(mainTurns).toContain('turn-1'); // protected: unreplied DM + latest usage!
    expect(mainTurns).not.toContain('turn-2'); // evicted!
    expect(mainTurns.length).toBeLessThanOrEqual(22);

    const childTurns = (db.prepare("SELECT turn_id FROM agent_work_turns WHERE session_id='child-1'").all() as { turn_id: string }[]).map(r => r.turn_id);
    expect(childTurns.length).toBeLessThanOrEqual(5);
    expect(childTurns).not.toContain('c-turn-1');

    // 2) Permanent replyAnchor resolves evicted turn-2's reply & duplicate message_sent does not hijack replyTurn.
    const anchor = work.replyAnchor('agent-a', 'reply-evicted');
    expect(anchor).toMatchObject({ session_id: 'main', turn_id: 'turn-2', node_id: 'node-1' });
    const dupMsg = { seq: seq++, event_id: 'dup-msg', root_agent_id: 'agent-a', session_id: 'main', turn_id: 'turn-active', type: 'message_sent', observed_at: ts(102), payload: { message_id: 'reply-evicted', conversation_id: 'conv-1' } };
    expect((await postBatch('j-ring', dupMsg.seq, [dupMsg])).statusCode).toBe(200);
    expect(work.replyAnchor('agent-a', 'reply-evicted')?.turn_id).toBe('turn-2');

    // 3) Unclassified subagent whose turns were evicted still has has_turns=true, so activity() counts stay current (no pendingLink stall).
    db.prepare("DELETE FROM agent_work_turns WHERE session_id='child-unclass'").run();
    const act = app.im.gateway.work['records'].summaries.activity('agent-a', 'main', true, '', 12, true);
    expect(act.running_count).not.toBeNull();

    // 4) Delegation graph still knows child-1's status/turn_id even if all its turns are evicted!
    db.prepare("DELETE FROM agent_work_turns WHERE session_id='child-1'").run();
    const del = work.delegation('agent-a', 'node-1', '3d', new Date().toISOString(), '', 24);
    const childNode = del.nodes.find(n => n.session_id === 'child-1');
    expect(childNode).toMatchObject({ session_id: 'child-1', status: 'completed', turn_id: 'c-turn-8' });

    // 5) workExecutionLinks stays resolved on tool:call-turn-25 even after c-turn-1 was evicted!
    const item25 = work.item('agent-a', 'main', 'turn-25', 'tool:call-turn-25');
    expect(item25.execution_links).toEqual([{ kind: 'child', session_id: 'child-1', turn_id: 'c-turn-1', title: 'Subtask 1' }]);

    // 6) Stripped offline skeleton item omits detail_deferred (never false!) and sets offline_detail_omitted=true + detail_source='im_skeleton'.
    expect(item25.detail_deferred).toBeUndefined();
    expect(item25.offline_detail_omitted).toBe(true);
    expect(item25.detail_source).toBe('im_skeleton');
    expect(() => workHttp.item.response.parse(item25)).not.toThrow();

    // 7) Permission item is exempt from skeletonization and keeps options intact.
    const permItem = work.item('agent-a', 'main', 'turn-active', 'permission:perm-1');
    expect(permItem.offline_detail_omitted).toBeUndefined();
    expect(permItem.payload.options).toEqual([{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }]);

    // 8) Revisions remain strictly monotonic even after pruning events older than 3 days.
    const revBeforeExpire = work.revision('agent-a');
    work.pruneAgentRingBuffer('agent-a', { nowMs: Date.now() + 10 * 86_400_000 });
    expect(work.revision('agent-a')).toBe(revBeforeExpire);
  });

  test('scaled 4,000-agent capacity benchmark keeps steady-state logical & physical IM storage within Tier 2 budget', async () => {
    const AGENT_COUNT = 40;
    const TURNS_PER_AGENT = 50;
    const agentIds = Array.from({ length: AGENT_COUNT }, (_, i) => `bench-agent-${i}`);
    const { db, postBatch } = await setupServer(agentIds);
    const dbBytes = () =>
      Number((db.prepare('PRAGMA page_size').get() as { page_size: number }).page_size) *
      Number((db.prepare('PRAGMA page_count').get() as { page_count: number }).page_count);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM;');
    const baselineDbBytes = dbBytes();

    // Spread 50 turns across 7 days (~7 turns/day) so 3-day window expiry & 20-turn ring buffer both run naturally.
    const benchBaseMs = Date.now() - 7 * 86_400_000;
    const stepMs = Math.floor((7 * 86_400_000 - 60_000) / TURNS_PER_AGENT);
    let seq = 1;
    for (const agentId of agentIds) {
      const reg = { seq: seq++, event_id: `${agentId}:reg`, root_agent_id: agentId, session_id: `${agentId}:main`, type: 'session_registered', observed_at: new Date(benchBaseMs).toISOString(), payload: { scope: 'global_main', runtime: 'dsh' } };
      expect((await postBatch('j-bench', reg.seq, [reg])).statusCode).toBe(200);
      // Exercise real batched uploads without making disk flush latency the storage metric.
      const batch: unknown[] = [];
      for (let t = 1; t <= TURNS_PER_AGENT; t++) {
        // Realistic multi-item turn: turn_started + 24 KiB tool_end + assistant message w/ reasoning + message_sent + turn_end.
        const obs = new Date(benchBaseMs + t * stepMs).toISOString();
        const base = makeTurnEvents(agentId, `${agentId}:main`, `t-${t}`, seq, { skeleton: false, toolSize: 24_000, messageId: `${agentId}:m-${t}`, usageTokens: 1500, observedAt: obs });
        const msgEv = { seq: seq + base.length - 1, event_id: `${agentId}:t-${t}:asst`, root_agent_id: agentId, session_id: `${agentId}:main`, turn_id: `t-${t}`, type: 'assistant_message', observed_at: obs, payload: { text: '结论摘要。'.repeat(400), reasoning_content: '深度思考。'.repeat(600) } };
        const turnEnd = { ...base[base.length - 1]!, seq: seq + base.length };
        const raw = [...base.slice(0, -1), msgEv, turnEnd];
        const events = raw.map(e => skeletonizeWorkEventForSync(e, sha256(JSON.stringify(e.payload))));
        batch.push(...events);
        seq += events.length;
        if (batch.length + events.length > workSyncLimits.batchEvents || t === TURNS_PER_AGENT) {
          const res = await postBatch('j-bench', seq - batch.length, batch);
          expect(res.statusCode, res.body).toBe(200);
          expect(res.json().through_seq).toBe(seq - 1);
          batch.length = 0;
        }
      }
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM;');

    const totalBytes = Number(
      (db.prepare(`SELECT
        COALESCE((SELECT SUM(octet_length(payload)+octet_length(event_id)+64) FROM agent_work_events), 0) +
        COALESCE((SELECT SUM(octet_length(payload)+64) FROM agent_work_turns), 0) +
        COALESCE((SELECT SUM(octet_length(payload)+64) FROM agent_work_items), 0) +
        COALESCE((SELECT SUM(octet_length(payload)+64) FROM agent_work_sessions), 0) +
        COALESCE((SELECT SUM(64) FROM agent_work_revisions), 0) +
        COALESCE((SELECT SUM(64) FROM agent_work_journal_offsets), 0) +
        COALESCE((SELECT SUM(128) FROM work_sync_uploads), 0) +
        COALESCE((SELECT SUM(128) FROM work_sync_identities), 0) AS total`).get() as { total: number }).total,
    );
    const finalDbBytes = dbBytes();
    const marginalPhysicalPerAgent = (finalDbBytes - baselineDbBytes) / AGENT_COUNT;
    const logicalBytesPerAgent = totalBytes / AGENT_COUNT;

    const maxTurnsPerAgent = Number(
      (db.prepare(`SELECT MAX(c) AS m FROM (SELECT COUNT(*) AS c FROM agent_work_turns GROUP BY session_id)`).get() as { m: number }).m,
    );
    expect(maxTurnsPerAgent).toBeLessThanOrEqual(20);
    // Logical steady-state <= 60 KB/agent (<= 240 MB @ 4,000 agents); marginal physical SQLite (with indexes/B-trees) <= 160 KB/agent (<= 640 MB @ 4,000 agents).
    expect(logicalBytesPerAgent).toBeLessThanOrEqual(60 * 1024);
    expect((logicalBytesPerAgent * 4000) / (1024 * 1024)).toBeLessThanOrEqual(240);
    expect(marginalPhysicalPerAgent).toBeLessThanOrEqual(160 * 1024);
    expect((marginalPhysicalPerAgent * 4000) / (1024 * 1024)).toBeLessThanOrEqual(640);
    console.info(
      `[Tier2-Benchmark] logical=${(logicalBytesPerAgent / 1024).toFixed(1)}KB/agent (${((logicalBytesPerAgent * 4000) / (1024 * 1024)).toFixed(1)}MB@4k) | marginal_sqlite=${(marginalPhysicalPerAgent / 1024).toFixed(1)}KB/agent (${((marginalPhysicalPerAgent * 4000) / (1024 * 1024)).toFixed(1)}MB@4k) | raw_db=${(finalDbBytes / 1024).toFixed(1)}KB (baseline=${(baselineDbBytes / 1024).toFixed(1)}KB)`,
    );
  }, 60_000);

  test('preserves the 20-turn global_main floor even when >30 non-main active/unknown turns exist within TTL', async () => {
    const { app, db, postBatch } = await setupServer(['agent-a']);
    const work = app.im.gateway.work;
    work.register('agent-a', 'main', 'node-1', { scope: 'global_main' });
    const baseMs = Date.now() - 120_000;
    const ts = (offsetSec: number) => new Date(baseMs + offsetSec * 1000).toISOString();
    let seq = 1;

    const reg = { seq: seq++, event_id: 'reg-floor', root_agent_id: 'agent-a', session_id: 'main', type: 'session_registered', observed_at: ts(0), payload: { scope: 'global_main' } };
    expect((await postBatch('j-floor', 1, [reg])).statusCode).toBe(200);

    for (let m = 1; m <= 25; m++) {
      const mt = makeTurnEvents('agent-a', 'main', `main-${m}`, seq, { skeleton: true, observedAt: ts(m) });
      expect((await postBatch('j-floor', seq, mt)).statusCode).toBe(200);
      seq += mt.length;
    }

    // Seed 35 fresh non-main unknown turns (within TTL) so keepKeys.size > maxTurnsCap (30).
    for (let c = 1; c <= 35; c++) {
      const sid = `child-unk-${c}`;
      db.prepare(`INSERT INTO agent_work_sessions VALUES(?,'agent-a','node-1','subagent','main',?)`)
        .run(sid, JSON.stringify({ scope: 'subagent', parent_session_id: 'main', child_agent_id: sid, has_turns: true, latest_turn_id: `cu-${c}`, latest_turn_status: 'unknown', latest_turn_seq: seq }));
      db.prepare(`INSERT INTO agent_work_turns VALUES(?,?,?,?)`)
        .run(sid, `cu-${c}`, seq++, JSON.stringify({ session_id: sid, turn_id: `cu-${c}`, status: 'unknown', usage: null, source_refs: [], started_at: ts(50) }));
    }

    work.pruneAgentRingBuffer('agent-a', { nowMs: Date.now() });
    const mainTurns = (db.prepare("SELECT turn_id FROM agent_work_turns WHERE session_id='main' ORDER BY seq DESC").all() as { turn_id: string }[]).map(r => r.turn_id);
    expect(mainTurns).toHaveLength(20);
    expect(mainTurns[0]).toBe('main-25');
    expect(mainTurns.at(-1)).toBe('main-6');
  });
});
