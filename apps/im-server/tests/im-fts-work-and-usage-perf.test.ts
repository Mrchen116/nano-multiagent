import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { StatementSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { skeletonizeWorkEventForSync } from '@nano/product-contracts/work-payload-bounds';
import { AgentLifecycles } from '../src/agent-lifecycle.js';
import { createServer } from '../src/server.js';
import { digest } from '../src/identity.js';
import { searchMessages } from '../src/message-search.js';
import { UsageStore } from '../src/usage-store.js';
import { TeamUsage } from '../src/usage-team.js';
import { resolveUsageWorkerSpec } from '../src/usage.js';
import { Work } from '../src/work.js';
import { registerActiveUser } from './helpers/team-fixture.js';
import { personalFixture } from './personal-fixture.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function countStatements<T>(fn: () => T): { result: T; queries: number } {
  let queries = 0;
  const origGet = StatementSync.prototype.get;
  const origAll = StatementSync.prototype.all;
  const origIterate = StatementSync.prototype.iterate;
  const origRun = StatementSync.prototype.run;
  StatementSync.prototype.get = function (...args: unknown[]) {
    queries++;
    return origGet.apply(this, args as []);
  };
  StatementSync.prototype.all = function (...args: unknown[]) {
    queries++;
    return origAll.apply(this, args as []);
  };
  StatementSync.prototype.iterate = function (...args: unknown[]) {
    queries++;
    return origIterate.apply(this, args as []);
  };
  StatementSync.prototype.run = function (...args: unknown[]) {
    queries++;
    return origRun.apply(this, args as []);
  };
  try {
    return { result: fn(), queries };
  } finally {
    StatementSync.prototype.get = origGet;
    StatementSync.prototype.all = origAll;
    StatementSync.prototype.iterate = origIterate;
    StatementSync.prototype.run = origRun;
  }
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe('IM server FTS streaming, Work ring-buffer/revision/N+1, and Usage regressions', () => {
  it('A4: skips FTS rebuild during appendDelta and syncs on complete, discard, and agent disable interruption', () => {
    const { ctx, db } = personalFixture();
    const streaming = ctx.messaging.insertMessage('peer', 'a1', 'agent', '', [], null, 'running');

    const { queries } = countStatements(() => {
      for (let i = 0; i < 40; i++) {
        ctx.messaging.records.appendDelta(streaming.id, `流式片段${i} `);
      }
    });
    // 2 SQL statements per delta (SELECT content + UPDATE content); zero FTS delete/insert work.
    expect(queries).toBe(80);
    expect(searchMessages(db, { targets: ['peer'], terms: ['流式片段39'], action: 'search' })).toEqual([]);

    // complete() without final_content indexes the accumulated streaming text once.
    ctx.messaging.records.complete(ctx.messaging.message(streaming.id), { kind: 'message_completed' });
    expect(
      searchMessages(db, { targets: ['peer'], terms: ['流式片段39'], action: 'search' }).map(r => r.id),
    ).toEqual([streaming.id]);

    // discard() removes the provisional message and cleans its FTS row via trigger.
    const provisional = ctx.messaging.insertMessage('peer', 'a1', 'agent', '待丢弃草稿', [], null, 'running');
    ctx.messaging.records.appendDelta(provisional.id, ' 补充内容');
    ctx.messaging.records.discard(provisional.id);
    expect(db.prepare('SELECT 1 FROM messages_fts WHERE message_id=?').get(provisional.id)).toBeUndefined();

    // Disabling an Agent mid-stream transitions the running message to failed and indexes its partial text.
    const interrupted = ctx.messaging.insertMessage('peer', 'a1', 'agent', '', [], null, 'running');
    ctx.messaging.records.appendDelta(interrupted.id, '中断前已输出的关键结论');
    expect(searchMessages(db, { targets: ['peer'], terms: ['关键结论'], action: 'search' })).toEqual([]);
    (ctx.gateway as any).tasks = { freezeAgent: vi.fn() };
    (ctx.gateway as any).nodes = new Map();
    (ctx.gateway as any).send = vi.fn();
    new AgentLifecycles(ctx).change('a', 'u1', { enabled: false, expected_revision: 1, request_id: 'req-disable-a4' });
    expect(
      searchMessages(db, { targets: ['peer'], terms: ['关键结论'], action: 'search' }).map(r => r.id),
    ).toEqual([interrupted.id]);
  });

  it('B2: throttles pruneAgentRingBuffer across mid-turn append batches and reads revision() in O(1) from watermark', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'im-b2-work-'));
    const app = await createServer({ dbPath: join(dir, 'im.db'), publicUrl: 'http://127.0.0.1:0' });
    cleanups.push(async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const db = app.im.db;
    const ts = new Date().toISOString();
    db.prepare(`INSERT INTO users(id,username,display_name,owner_id,membership_status,created_at) VALUES('u-o','owner','Owner','o1','active',?)`).run(ts);
    db.prepare(`INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version,created_at) VALUES('n1','o1','N1','online',?,1,'1.0.0',?)`).run(ts, ts);
    db.prepare(`INSERT INTO node_binding_state(node_id,node_epoch,runtime_token_hash,owner_id) VALUES('n1',1,?,'o1')`).run(digest('tok'));
    db.prepare(`INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at) VALUES('ag1','o1','n1','Ag1','global',?,?)`).run(ts, ts);
    app.im.messaging.agentUser('ag1');

    const work = app.im.gateway.work;
    const pruneSpy = vi.spyOn(work['records'], 'pruneAgentRingBuffer');
    const appendEvent = (seq: number, event: Record<string, unknown>) => {
      const skel = skeletonizeWorkEventForSync(
        { seq, root_agent_id: 'ag1', session_id: 'main-1', observed_at: ts, ...event } as any,
        sha256(JSON.stringify(event.payload)),
      );
      work.append('n1', { journal_id: 'j1', from_seq: seq, events: [skel] });
    };

    appendEvent(1, { event_id: 'e-1', type: 'session_registered', payload: { scope: 'global_main' } });
    appendEvent(2, { event_id: 'e-2', turn_id: 't1', type: 'turn_started', payload: { origin: 'inbox', started_at: ts } });
    for (let s = 3; s <= 12; s++) {
      appendEvent(s, {
        event_id: `e-${s}`,
        turn_id: 't1',
        type: 'text_delta',
        payload: { message_id: 'm1', delta: `chunk-${s}` },
      });
    }
    // Mid-turn batches under threshold do not invoke pruneAgentRingBuffer synchronously.
    expect(pruneSpy).toHaveBeenCalledTimes(0);

    // Turn completion triggers a single coalesced prune.
    appendEvent(13, { event_id: 'e-13', turn_id: 't1', type: 'turn_end', payload: { completed: true, finished_at: ts } });
    expect(pruneSpy).toHaveBeenCalledTimes(1);

    // revision() reads the maintained watermark in 1 PK lookup (no MAX scan over agent_work_events).
    const fastRev = countStatements(() => work.revision('ag1'));
    expect(fastRev.result).toBe(13);
    expect(fastRev.queries).toBe(1);

    // Legacy DB without a watermark row safely initializes on first read, then serves from watermark in 1 query.
    db.prepare('DELETE FROM agent_work_revisions WHERE root_agent_id=?').run('ag1');
    const coldRev = work.revision('ag1');
    expect(coldRev).toBe(13);
    const warmRev = countStatements(() => work.revision('ag1'));
    expect(warmRev.result).toBe(13);
    expect(warmRev.queries).toBe(1);
  });

  it('B3: eliminates N+1 SQL queries in WorkRecords.items() and Work.query() while preserving output parity', () => {
    const { ctx, db, principal, args } = personalFixture();
    const work = new Work(ctx);
    const ts = '2026-04-20T01:00:00.000Z';

    // 1) WorkRecords.items(): 30 tool items (28 plain tools + 1 subagent launch + 1 worker dispatch).
    db.prepare("UPDATE agent_profiles SET work_mode='global' WHERE agent_id='a'").run();
    const events: any[] = [
      { seq: 1, event_id: 'w-1', root_agent_id: 'a', session_id: 's1', type: 'session_registered', observed_at: ts, payload: { scope: 'global_main' } },
      { seq: 2, event_id: 'w-2', root_agent_id: 'a', session_id: 's1', turn_id: 't1', type: 'turn_started', observed_at: ts, payload: { origin: 'inbox', started_at: ts } },
      { seq: 3, event_id: 'w-3', root_agent_id: 'a', session_id: 's1', type: 'session_linked', observed_at: ts, payload: { parent_session_id: 's1', child_session_id: 'sub-1', parent_tool_call_id: 'call-sub', title: 'Researcher' } },
      { seq: 4, event_id: 'w-4', root_agent_id: 'a', session_id: 'sub-1', turn_id: 'st1', type: 'turn_started', observed_at: ts, payload: { origin: 'subagent', started_at: ts } },
      { seq: 5, event_id: 'w-5', root_agent_id: 'a', session_id: 'wrk-1', type: 'worker_state', observed_at: ts, payload: { runtime: 'dsh', call_id: 'call-wrk', parent_session_id: 's1', title: 'Worker 1', status: 'running' } },
      { seq: 6, event_id: 'w-6', root_agent_id: 'a', session_id: 'wrk-1', turn_id: 'wt1', type: 'turn_started', observed_at: ts, payload: { origin: 'worker', started_at: ts } },
      { seq: 7, event_id: 'w-7', root_agent_id: 'a', session_id: 's1', turn_id: 't1', type: 'tool_end', observed_at: ts, payload: { call_id: 'call-sub', name: 'subagent', arguments: {}, presentation: { summary: 'spawned' } } },
      { seq: 8, event_id: 'w-8', root_agent_id: 'a', session_id: 's1', turn_id: 't1', type: 'tool_end', observed_at: ts, payload: { call_id: 'call-wrk', name: 'delegate_worker', arguments: { action: 'start' }, presentation: { summary: 'delegated' } } },
    ];
    for (let i = 0; i < 28; i++) {
      events.push({
        seq: 9 + i,
        event_id: `w-tool-${i}`,
        root_agent_id: 'a',
        session_id: 's1',
        turn_id: 't1',
        type: 'tool_end',
        observed_at: ts,
        payload: { call_id: `call-bash-${i}`, name: 'bash', arguments: { cmd: `echo ${i}` }, presentation: { summary: `ok ${i}` } },
      });
    }
    work.append('n', { journal_id: 'j-b3', from_seq: 1, events });

    const pageRun = countStatements(() => work.items('a', 's1', 't1', 0, 50, undefined, true, false));
    expect(pageRun.result.items).toHaveLength(30);
    // Previously 30 tools triggered ~95+ per-item queries; batched preloading stays O(1) per page.
    expect(pageRun.queries).toBeLessThanOrEqual(15);

    // Exact output parity with single-item reads for both linked tools and plain tools.
    for (const id of ['tool:call-sub', 'tool:call-wrk', 'tool:call-bash-0']) {
      const fromPage = pageRun.result.items.find(item => item.item_id === id);
      const single = work.item('a', 's1', 't1', id);
      expect(fromPage).toEqual(single);
    }
    expect(pageRun.result.items.find(i => i.item_id === 'tool:call-sub')?.execution_links).toEqual([
      { kind: 'child', session_id: 'sub-1', title: 'Researcher' },
    ]);
    expect(pageRun.result.items.find(i => i.item_id === 'tool:call-wrk')?.execution_links).toEqual([
      { kind: 'child', session_id: 'wrk-1', turn_id: 'wt1', title: 'Worker 1' },
    ]);

    // 2) Work.query() PA cross-conversation search over 24 messages avoids per-item N+1 hydration & sourceFacts.
    for (let i = 0; i < 12; i++) {
      ctx.messaging.insertMessage('chat', 'u1', 'user', `batch_marker owner note ${i}`);
      ctx.messaging.insertMessage('peer', 'u2', 'user', `batch_marker peer reply ${i}`);
    }
    const smallRun = countStatements(() =>
      work.query(principal, { ...args, session_id: 's1', action: 'search', query: 'batch_marker', limit: 4 }),
    );
    const queryRun = countStatements(() =>
      work.query(principal, { ...args, session_id: 's1', action: 'search', query: 'batch_marker', limit: 24 }),
    );
    expect(queryRun.result.messages).toHaveLength(24);
    // Scaling page size 6x (4 -> 24 messages) must add ~0 marginal SQL queries (true O(1) batching, not N+1).
    expect(queryRun.queries - smallRun.queries).toBeLessThanOrEqual(5);
    const ownerItem = queryRun.result.messages.find((m: any) => m.source.conversation_id === 'chat');
    const peerItem = queryRun.result.messages.find((m: any) => m.source.conversation_id === 'peer');
    expect(ownerItem).toMatchObject({
      sender: { is_owner: true },
      source: { conversation_id: 'chat', name: 'u1', delivery: 'participant', owner_can_read: true },
    });
    expect(peerItem).toMatchObject({
      sender: { is_owner: false },
      source: { conversation_id: 'peer', name: 'u1 ↔ u2', delivery: 'observer', owner_can_read: true },
    });
    // Ensure pa_source_reads was still recorded for every returned message.
    const readCount = (db.prepare('SELECT COUNT(*) AS n FROM pa_source_reads').get() as { n: number }).n;
    expect(readCount).toBe(24);
  });

  it('B4: resolves src/usage-worker.ts without stale ../lib fallback and keeps TeamUsage consent/sample consistent without file source', async () => {
    // 1) Running from src/usage.ts resolves sibling src/usage-worker.ts (never ../lib/usage-worker.js).
    const srcUsageUrl = pathToFileURL(resolve(import.meta.dirname, '../src/usage.ts')).href;
    const srcSpec = resolveUsageWorkerSpec(srcUsageUrl);
    expect(srcSpec.url.pathname.endsWith('/src/usage-worker.ts')).toBe(true);
    expect(srcSpec.execArgv[0]).toBe('--import');

    // 2) Running from compiled directory picks sibling usage-worker.js with empty execArgv.
    const sandbox = mkdtempSync(join(tmpdir(), 'im-b4-worker-'));
    cleanups.push(() => rmSync(sandbox, { recursive: true, force: true }));
    const libDir = join(sandbox, 'lib');
    const srcDir = join(sandbox, 'src');
    mkdirSync(libDir, { recursive: true });
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(join(libDir, 'usage.js'), '');
    writeFileSync(join(libDir, 'usage-worker.js'), '');
    const libSpec = resolveUsageWorkerSpec(pathToFileURL(join(libDir, 'usage.js')).href);
    expect(libSpec.url.pathname.endsWith('/lib/usage-worker.js')).toBe(true);
    expect(libSpec.execArgv).toEqual([]);

    // 3) Missing sibling worker in src/ fails closed instead of silently picking up ../lib/usage-worker.js.
    writeFileSync(join(srcDir, 'usage.ts'), '');
    expect(() => resolveUsageWorkerSpec(pathToFileURL(join(srcDir, 'usage.ts')).href)).toThrow('usage_worker_not_found');

    // 4) TeamUsage with source=undefined or ':memory:' never claims team_enabled=true while sample() is undefined.
    for (const source of [undefined, ':memory:']) {
      const store = new UsageStore(':memory:', 'https://stats.example.test/im/v1/usage/ingest', 'test', 'team');
      try {
        store.consent('owner-1', true);
        const team = new TeamUsage(store, source);
        team.consent('owner-1', true);
        expect(team.state('owner-1')).toEqual({ team_enabled: false, team_suspended: false });
        expect(team.sample()).toBeUndefined();
      } finally {
        store.close();
      }
    }

    // 5) End-to-end HTTP check with :memory: DB: personal consent succeeds while team_enabled stays false.
    const app = await createServer({
      dbPath: ':memory:',
      uploadDir: join(sandbox, 'uploads'),
      publicUrl: 'http://127.0.0.1:18250',
      jwtSecret: 'test-jwt-secret-32-chars-minimum-ok',
      officialReleaseFallback: false,
      usage: {
        receiverUrl: 'https://stats.example.test/im/v1/usage/ingest',
        token: 'test-token',
        acceptToken: 'test-token',
        channel: 'test',
      },
    });
    cleanups.push(() => app.close());
    const owner = await registerActiveUser(app.im.identity, 'owner_b4', 'password-1234', 'Owner B4');
    await expect.poll(() => app.im.usage?.state(owner.user.owner_id).available, { timeout: 10_000 }).toBe(true);
    const res = await app.inject({
      method: 'PATCH',
      url: '/im/v1/usage/consent',
      headers: {
        authorization: `Bearer ${owner.access_token}`,
        accept: 'application/json; usage=2',
      },
      payload: {
        enabled: true,
        receiver: 'https://stats.example.test/im/v1/usage/ingest',
        policy_version: '1',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ enabled: true, team_enabled: false });
  }, 30_000);
});
