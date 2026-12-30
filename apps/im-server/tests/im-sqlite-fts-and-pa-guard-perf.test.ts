import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db.js';
import { ensureMessageFtsIndex, MESSAGE_FTS_TOKENIZER_VERSION } from '../src/lexical-search.js';
import { searchMessages } from '../src/message-search.js';
import { NodeUpdates } from '../src/node-updates.js';
import { personalFixture } from './personal-fixture.js';

function explain(db: DatabaseSync, sql: string, ...params: unknown[]): string[] {
  return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as any[])) as Array<{ detail: string }>).map(
    r => r.detail,
  );
}

function countQueries<T>(fn: () => T): { result: T; queries: number; ms: number } {
  let queries = 0;
  const origGet = StatementSync.prototype.get;
  const origAll = StatementSync.prototype.all;
  const origIterate = StatementSync.prototype.iterate;
  const origRun = StatementSync.prototype.run;
  StatementSync.prototype.get = function (...args: any[]) {
    queries++;
    return origGet.apply(this, args as any);
  };
  StatementSync.prototype.all = function (...args: any[]) {
    queries++;
    return origAll.apply(this, args as any);
  };
  StatementSync.prototype.iterate = function (...args: any[]) {
    queries++;
    return origIterate.apply(this, args as any);
  };
  StatementSync.prototype.run = function (...args: any[]) {
    queries++;
    return origRun.apply(this, args as any);
  };
  const t0 = performance.now();
  try {
    const result = fn();
    return { result, queries, ms: performance.now() - t0 };
  } finally {
    StatementSync.prototype.get = origGet;
    StatementSync.prototype.all = origAll;
    StatementSync.prototype.iterate = origIterate;
    StatementSync.prototype.run = origRun;
  }
}

it('IM-9: binds messages_fts.rowid to messages.rowid, migrates v2 databases cleanly, and eliminates O(N^2) startup & O(N) delta FTS scans', () => {
  expect(MESSAGE_FTS_TOKENIZER_VERSION).toBe('v3');

  const directory = mkdtempSync(join(tmpdir(), 'nano-im9-fts-'));
  const dbPath = join(directory, 'im.sqlite');
  try {
    {
      const { ctx, db } = personalFixture();
      const m1 = ctx.messaging.insertMessage('peer', 'u1', 'user', 'legacy migration alpha');
      const m2 = ctx.messaging.insertMessage('chat', 'a1', 'agent', '', [], null, 'completed', {
        interactive: { format: 'openui', catalog_version: 'nano-iui-1', source: 'root = Text("互动卡片检索词")' },
      });
      db.prepare('VACUUM INTO ?').run(dbPath);
      const legacy = new DatabaseSync(dbPath);
      try {
        legacy.exec(`
          DROP TRIGGER IF EXISTS trg_messages_fts_delete;
          CREATE TRIGGER trg_messages_fts_delete AFTER DELETE ON messages BEGIN
            DELETE FROM messages_fts WHERE message_id = OLD.id;
          END;
          DELETE FROM messages_fts;
          INSERT INTO messages_fts(rowid, message_id, content_tokens, interactive_tokens)
            VALUES(999001, '${m1.id}', 'stale', ''), (999002, '${m2.id}', '', 'stale');
          INSERT OR REPLACE INTO messages_fts_meta(key, value) VALUES('tokenizer_version', 'v2');
        `);
      } finally {
        legacy.close();
      }
    }

    const upgraded = openDatabase(dbPath);
    try {
      expect(
        upgraded.prepare("SELECT value FROM messages_fts_meta WHERE key = 'tokenizer_version'").get(),
      ).toEqual({ value: 'v3' });
      const misaligned = upgraded
        .prepare(
          'SELECT count(*) AS n FROM messages m LEFT JOIN messages_fts f ON f.rowid = m.rowid WHERE f.message_id IS DISTINCT FROM m.id',
        )
        .get() as { n: number };
      expect(misaligned.n).toBe(0);

      const triggerSql = (
        upgraded
          .prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_messages_fts_delete'")
          .get() as { sql: string }
      ).sql;
      expect(triggerSql).toContain('rowid = OLD.rowid');

      expect(searchMessages(upgraded, { targets: ['peer'], terms: ['alpha'], action: 'search' })).toHaveLength(1);
      expect(searchMessages(upgraded, { targets: ['chat'], terms: ['检索词'], action: 'search' })).toHaveLength(1);

      const targetRow = upgraded.prepare("SELECT rowid, id FROM messages WHERE conversation_id='peer' LIMIT 1").get() as {
        rowid: number;
        id: string;
      };
      upgraded.prepare('DELETE FROM messages WHERE id = ?').run(targetRow.id);
      expect(upgraded.prepare('SELECT 1 FROM messages_fts WHERE rowid = ?').get(targetRow.rowid)).toBeUndefined();
    } finally {
      upgraded.close();
    }

    const { ctx, db } = personalFixture();
    db.exec('BEGIN');
    const ins = db.prepare(
      "INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,attachments_json,delivery_status,created_at) VALUES(?,?,?,'user',?,'[]','completed','2026-01-01T00:00:00Z')",
    );
    for (let i = 0; i < 2500; i++) {
      ins.run(`fts-bench-${i}`, 'peer', 'u2', `historical benchmark message content token_${i} discussion`);
    }
    db.exec('COMMIT');
    db.exec("INSERT INTO messages_fts(rowid,message_id,content_tokens,interactive_tokens) VALUES(-1,'fts-bench-1','stale','')");
    const repaired = countQueries(() => ensureMessageFtsIndex(db));
    expect(repaired.queries).toBeLessThan(2520);
    expect(db.prepare("SELECT count(*) n FROM messages_fts WHERE message_id='fts-bench-1'").get()?.n).toBe(1);
    expect(db.prepare('SELECT 1 FROM messages_fts WHERE rowid=-1').get()).toBeUndefined();

    const eqpNotExists = explain(
      db,
      'SELECT m.id FROM messages m WHERE NOT EXISTS (SELECT 1 FROM messages_fts f WHERE f.rowid = m.rowid)',
    );
    expect(eqpNotExists.join(' | ')).not.toContain('VIRTUAL TABLE INDEX 0: |');
    expect(eqpNotExists.some(d => d.includes('VIRTUAL TABLE INDEX 0:='))).toBe(true);

    const eqpDeleteByRowid = explain(db, 'DELETE FROM messages_fts WHERE rowid = ?', 1);
    expect(eqpDeleteByRowid.some(d => d.includes('VIRTUAL TABLE INDEX 0:='))).toBe(true);

    const warmCheck = countQueries(() => ensureMessageFtsIndex(db));
    expect(warmCheck.queries).toBeLessThanOrEqual(5);
    expect(warmCheck.ms).toBeLessThan(1500);

    const streamMsg = ctx.messaging.insertMessage('peer', 'a1', 'agent', 'streaming', [], null, 'running');
    const deltaRun = countQueries(() => {
      for (let i = 0; i < 100; i++) {
        ctx.messaging.records.appendDelta(streamMsg.id, ` streamtok_${i}`);
      }
    });
    // Per-delta appends must not rebuild FTS on each chunk (2 queries/delta: SELECT + UPDATE).
    expect(deltaRun.queries).toBeLessThanOrEqual(250);
    expect(deltaRun.ms).toBeLessThan(1000);
    expect(searchMessages(db, { targets: ['peer'], terms: ['streamtok_99'], action: 'search' })).toEqual([]);
    ctx.messaging.records.complete(ctx.messaging.message(streamMsg.id), { kind: 'message_completed' });
    expect(
      searchMessages(db, { targets: ['peer'], terms: ['streamtok_99'], action: 'search' }).map(r => r.id),
    ).toEqual([streamMsg.id]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('IM-10: indexes messages(sender_user_id, sender_type) and memoizes PersonalAgents.authorizationGuard with exact invalidation and rollback safety', () => {
  const { ctx, db, service, principal, args } = personalFixture();

  const eqpSender = explain(
    db,
    "SELECT * FROM messages WHERE sender_user_id=? AND sender_type='user' ORDER BY rowid",
    'u1',
  );
  expect(eqpSender.join(' | ')).toContain('SEARCH messages USING INDEX messages_by_sender');
  expect(eqpSender.join(' | ')).not.toContain('USE TEMP B-TREE');

  db.prepare(
    "INSERT INTO conversations(id,title,type,created_at) VALUES('pa-grp','PA Group','group',datetime('now')),('obs-grp','Observer Group','group',datetime('now'))",
  ).run();
  db.prepare(
    "INSERT INTO conversation_participants(conversation_id,user_id) VALUES('pa-grp','u1'),('pa-grp','u2'),('pa-grp','a1'),('obs-grp','u1'),('obs-grp','u2')",
  ).run();

  db.exec('BEGIN');
  const ins = db.prepare(
    "INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,attachments_json,delivery_status,created_at) VALUES(?,?,?,?,?,'[]','completed','2026-01-01T00:00:00Z')",
  );
  for (let i = 0; i < 250; i++) {
    ins.run(`own-dm-${i}`, 'chat', 'u1', 'user', `Owner DM instruction ${i}`);
    ins.run(`own-obs-${i}`, 'obs-grp', 'u1', 'user', `<mention type="user" target_id="a1"/> Observer msg ${i}`);
  }
  for (let i = 0; i < 1500; i++) {
    ins.run(`other-${i}`, 'peer', 'u2', 'user', `Peer noise ${i}`);
  }
  db.exec('COMMIT');

  ctx.messaging.insertMessage('pa-grp', 'u1', 'user', '<mention type="user" target_id="a1"/> Group directive');
  ctx.messaging.insertMessage('pa-grp', 'u1', 'user', 'Unaddressed group chat');
  const proposal = service.actions.prepare(principal, {
    ...args,
    representation: 'owner',
    request_key: 'rep-1',
    conversation_id: 'peer',
    content: 'Represented message',
  });
  const verdict = service.actions.review(principal, {
    ...args,
    proposal_ref: proposal.proposal_ref,
    payload_digest: proposal.payload_digest,
    evidence_digest: proposal.evidence_digest,
    verdict: { decision: 'allow' },
  });
  service.actions.commit(principal, {
    ...args,
    proposal_ref: proposal.proposal_ref,
    verdict_ref: verdict.verdict_ref,
  });

  const binding = service.authority(principal, args);

  const referenceHash = createHash('sha256');
  for (const row of db.prepare("SELECT * FROM messages WHERE sender_user_id=? AND sender_type='user' ORDER BY rowid").all('u1') as any[]) {
    if (service.directOwnerMessage(binding, row) && service.messageAllowed(binding, row)) {
      referenceHash.update(JSON.stringify(service.messageEvidence(binding, row)) + '\n');
    }
  }
  const expectedDigest = referenceHash.digest('hex');

  const freshService = new (service.constructor as typeof service)(ctx);
  const cold = countQueries(() => freshService.authorizationGuard(binding));
  expect(cold.result).toBe(expectedDigest);
  expect(cold.queries).toBeLessThan(60);

  const warm = countQueries(() => freshService.authorizationGuard(binding));
  expect(warm.result).toBe(expectedDigest);
  expect(warm.queries).toBeLessThanOrEqual(3);

  const agentMsg = ctx.messaging.insertMessage('chat', 'a1', 'agent', 'replying', [], null, 'running');
  ctx.messaging.records.appendDelta(agentMsg.id, ' more tokens');
  db.prepare("UPDATE users SET avatar_version='v2' WHERE id='u1'").run();
  const afterUnrelated = countQueries(() => freshService.authorizationGuard(binding));
  expect(afterUnrelated.result).toBe(expectedDigest);
  expect(afterUnrelated.queries).toBeLessThanOrEqual(3);

  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('obs-grp','a1')").run();
  expect(freshService.authorizationGuard(binding)).not.toBe(expectedDigest);

  freshService.updatePolicy('o1', { expected_revision: 1, excluded_conversation_ids: ['obs-grp'] });
  expect(freshService.authorizationGuard(binding)).toBe(expectedDigest);

  db.exec('BEGIN');
  db.prepare(
    "INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,attachments_json,delivery_status,created_at) VALUES('tx-rollback','chat','u1','user','Uncommitted instruction','[]','completed','2026-02-01T00:00:00Z')",
  ).run();
  expect(freshService.authorizationGuard(binding)).not.toBe(expectedDigest);
  db.exec('ROLLBACK');
  expect(freshService.authorizationGuard(binding)).toBe(expectedDigest);
});

it('IM-11: indexes task_graphs(conversation_id) and active relay_tasks(target_node_id) and drains NodeUpdates.replay directly', () => {
  const { ctx, db } = personalFixture();

  const eqpTaskGraphs = explain(
    db,
    'SELECT * FROM task_graphs WHERE conversation_id=? ORDER BY updated_at DESC, graph_id DESC',
    'chat',
  );
  expect(eqpTaskGraphs.join(' | ')).toContain('SEARCH task_graphs USING INDEX task_graphs_conversation');
  expect(eqpTaskGraphs.join(' | ')).not.toContain('USE TEMP B-TREE');

  const eqpRelayTasks = explain(
    db,
    "SELECT DISTINCT message_id,conversation_id FROM relay_tasks WHERE target_node_id=? AND status IN ('queued','sent','accepted')",
    'n',
  );
  expect(eqpRelayTasks.join(' | ')).toContain('COVERING INDEX relay_tasks_active_node');
  expect(eqpRelayTasks.join(' | ')).not.toContain('USE TEMP B-TREE');

  const releaseDir = mkdtempSync(join(tmpdir(), 'nano-im11-updates-'));
  try {
    const target = {
      version: '1.2.3',
      source_commit: 'a'.repeat(40),
      sha256: 'b'.repeat(64),
      package: 'nano-node.tgz',
      node_major: 24,
      pnpm_version: '11.7.0',
      updater_protocol: 1,
      data_epoch: 1,
      download_url: 'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/nano-node.tgz',
    };
    writeFileSync(join(releaseDir, 'manifest.json'), JSON.stringify(target));
    ctx.publicUrl = 'https://im.test';
    ctx.gateway.isOnline = () => true;
    const updates = (ctx.updates = new NodeUpdates(ctx, releaseDir));
    const identity = { node_id: 'n', owner_id: 'o1', node_epoch: 1 };
    updates.register(identity, {
      kind: 'managed',
      version: '1.2.2',
      source_commit: 'c'.repeat(40),
      sha256: 'd'.repeat(64),
      updater_protocol: 1,
      data_epoch: 1,
    });
    const op = updates.begin('n', 'o1', { request_id: 'req-1', version: target.version, sha256: target.sha256 });
    updates.report(identity, { operation_id: op.id, action: 'progress', state: 'downloading' });
    updates.report(identity, { operation_id: op.id, action: 'progress', state: 'installing' });
    updates.report(identity, { operation_id: op.id, action: 'prepare' });

    const drainSpy = vi.spyOn(ctx.messaging.delivery, 'drain');
    const deliverRelaysSpy = vi.spyOn(ctx.messaging, 'deliverRelays');
    updates.report(identity, { operation_id: op.id, action: 'resume' });
    expect(drainSpy).toHaveBeenCalledWith('n');
    expect(deliverRelaysSpy).not.toHaveBeenCalled();
  } finally {
    rmSync(releaseDir, { recursive: true, force: true });
  }
});
