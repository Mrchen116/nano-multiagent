import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db.js';
import { personalFixture } from './personal-fixture.js';

it('finds joined candidates by reader and keeps the final access check, hidden state and order', () => {
  const { ctx, db } = personalFixture();
  // u1 owns the PA by binding. Its profile belongs to o1, a different identifier.
  db.exec(`
    UPDATE conversations SET created_at='2026-01-01';
    UPDATE conversation_participants SET is_pinned=1 WHERE conversation_id='peer' AND user_id='u1';
    INSERT INTO conversations(id,title,type,created_at) VALUES
      ('observed','Observed','direct','2026-01-04'),
      ('archive','Archive','direct','2026-01-03'),
      ('hidden','Hidden','direct','2026-01-05'),
      ('unjoined','Unjoined','group','2026-01-06');
    INSERT INTO conversation_participants(conversation_id,user_id) VALUES
      ('observed','a1'),('observed','u2'),('archive','u2'),
      ('hidden','u1'),('hidden','u2'),('unjoined','a1'),('unjoined','u2');
    INSERT INTO conversation_historical_readers VALUES ('archive','u1','now'),('peer','u1','now');
    INSERT INTO conversation_user_hidden VALUES ('hidden','u1','now');
    UPDATE conversations SET visibility='public' WHERE id='unjoined';
  `);
  const prepare = vi.spyOn(db, 'prepare');
  const rows = ctx.messaging.conversations('u1');
  const query = prepare.mock.calls.find(([sql]) => sql.includes('conversation_historical_readers') && sql.includes('FROM conversations'))?.[0];
  prepare.mockRestore();
  expect(rows.map(c => c.id)).toEqual(['peer', 'observed', 'archive', 'chat']);
  expect(rows.slice(1, 3)).toMatchObject([
    { is_observer: true, can_write: false },
    { is_observer: true, can_write: false },
  ]);
  db.exec("UPDATE agent_profiles SET is_stale=1 WHERE agent_id='a'");
  expect(ctx.messaging.conversations('u1', 'joined', { includeHidden: true }).map(c => c.id))
    .toEqual(['peer', 'hidden', 'archive', 'chat']);
  // Query counts alone do not reveal a per-request scan of all other users' chats.
  expect(query).toBeDefined();
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + query).all().map(row => row.detail).join('\n');
  expect(plan).toContain('participants_by_user');
  expect(plan).not.toMatch(/\bSCAN\b/);
});

it('observes a group reply if either the PA or its owner follows the thread', () => {
  const { db } = personalFixture();
  db.exec(`
    INSERT INTO conversations(id,title,created_at) VALUES ('g','Group','now');
    INSERT INTO conversation_participants(conversation_id,user_id) VALUES ('g','u1'),('g','u2'),('g','a1');
    INSERT INTO messages(id,conversation_id,sender_user_id,content,delivery_status,created_at)
      VALUES ('root','g','u2','Start','completed','now');
    INSERT INTO thread_follows(conversation_id,root_message_id,user_id,following)
      VALUES ('g','root','u1',0),('g','root','a1',0),('g','root','u2',1);
  `);
  const reply = db.prepare(`INSERT INTO messages(id,conversation_id,sender_user_id,content,delivery_status,created_at,thread_root_id)
    VALUES (?,'g','u2','Reply','completed','now','root')`);
  const emit = db.prepare(`INSERT INTO conversation_events(conversation_id,message_id,event_type,delivery_status,payload_json,created_at)
    VALUES ('g',?,'message.created','completed','{}','now')`);
  for (const id of ['neither', 'a1', 'u1', 'both']) {
    db.prepare("UPDATE thread_follows SET following=(user_id=? OR ?='both') WHERE user_id!='u2'").run(id, id);
    reply.run(id);
    emit.run(id);
  }
  expect(db.prepare("SELECT message_id FROM pa_source_events WHERE binding_id='binding' ORDER BY event_id").all())
    .toEqual([{ message_id: 'a1' }, { message_id: 'u1' }, { message_id: 'both' }]);
});

it('upgrades an existing database and only queues eligible PA observations once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'im-directory-'));
  const path = join(dir, 'center.sqlite');
  try {
    const old = openDatabase(path);
    try {
      old.exec(`
        DROP INDEX IF EXISTS pa_by_owner_user;
        DROP TRIGGER personal_observation_event;
        CREATE TRIGGER personal_observation_event AFTER INSERT ON conversation_events BEGIN SELECT 1; END;
        INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status)
          VALUES ('u','user','User','o','now','active'),('v','viewer','Viewer','v','now','active');
        INSERT INTO conversations(id,title,created_at) VALUES ('g','Group','now');
        INSERT INTO conversation_participants(conversation_id,user_id) VALUES ('g','u');
        INSERT INTO messages(id,conversation_id,sender_user_id,content,delivery_status,created_at)
          VALUES ('m','g','u','Hello','completed','now');
        INSERT INTO agent_profiles(agent_id,owner_id,display_name,created_at,updated_at)
          VALUES ('a','o','A','now','now'),('b','v','B','now','now');
        INSERT INTO personal_agent_bindings VALUES
          ('one','o','u','a','node',1,'owner','A','create','active',NULL,'now'),
          ('two','v','v','b','node',1,'other','B','create','active',NULL,'now');
        INSERT INTO pa_policies(binding_id) VALUES ('one'),('two');
      `);
    } finally {
      old.close();
    }
    const db = openDatabase(path);
    try {
      const emit = db.prepare(`INSERT INTO conversation_events
        (conversation_id,message_id,event_type,delivery_status,payload_json,created_at)
        VALUES ('g','m',?,?,'{}','now')`);
      emit.run('message.created', 'running');
      emit.run('message.completed', 'completed');
      emit.run('message.completed', 'completed');
      expect(db.prepare('SELECT binding_id,source_event_id FROM pa_source_events').all())
        .toEqual([{ binding_id: 'one', source_event_id: 2 }]);
      const plan = db.prepare('EXPLAIN QUERY PLAN SELECT agent_id FROM personal_agent_bindings WHERE owner_user_id=?').all('u');
      expect(plan.map(r => r.detail).join(' ')).toContain('SEARCH');
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
