// Build @nano/im-server first. This benchmark never opens a user-supplied database.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../lib/db.js';
import { ensureMessageFtsIndex } from '../lib/lexical-search.js';

const dir = mkdtempSync(join(tmpdir(), 'im-upgrade-'));
const file = join(dir, 'history.sqlite');
const indexes = ['profiles_by_owner', 'pa_by_owner_user', 'history_by_reader', 'conversation_events_created'];

function sizes() {
  const bytes = (suffix) => statSync(file + suffix, { throwIfNoEntry: false })?.size ?? 0;
  return { dbBytes: bytes(''), walBytes: bytes('-wal'), shmBytes: bytes('-shm') };
}

// Reconstruct the pre-1256 index layout without replaying unrelated schema migrations.
function seed(db) {
  db.exec(`
    BEGIN IMMEDIATE;
    DROP TABLE pending_receipt_notifications;
    ${indexes.map((name) => 'DROP INDEX ' + name + ';').join('\n')}
    CREATE INDEX conversation_events_message ON conversation_events(message_id,event_type);
    CREATE TEMP TABLE seq AS WITH RECURSIVE r(i) AS (
      VALUES(1) UNION ALL SELECT i+1 FROM r WHERE i<50000
    ) SELECT i FROM r;
    INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status)
      SELECT 'u'||i,'u'||i,'u'||i,'u'||i,datetime('now'),'active' FROM seq WHERE i<=1000;
    INSERT INTO conversations(id,title,created_at)
      SELECT 'g'||i,'chat-'||i,datetime('now') FROM seq;
    INSERT INTO conversation_historical_readers(conversation_id,user_id,archived_at)
      SELECT 'g'||i,'u'||(i%1000+1),datetime('now') FROM seq;
    INSERT INTO messages(id,conversation_id,sender_user_id,content,delivery_status,created_at)
      SELECT 'm'||i,'g'||i,'u'||(i%1000+1),'body-'||i,'completed',datetime('now') FROM seq;
    INSERT INTO message_receipts(message_id,recipient_id,status)
      SELECT 'm'||i,'u'||((i+1)%1000+1),i%3 FROM seq;
    INSERT INTO conversation_events(conversation_id,message_id,event_type,delivery_status,payload_json,created_at)
      SELECT 'g'||s.i,'m'||s.i,
        CASE r.i WHEN 1 THEN 'message.created' WHEN 20 THEN 'message.completed' ELSE 'message.delta' END,
        CASE r.i WHEN 20 THEN 'completed' ELSE 'running' END,json_object('part',r.i),datetime('now')
      FROM seq s CROSS JOIN (SELECT i FROM seq LIMIT 20) r;
    INSERT INTO agent_profiles(agent_id,owner_id,display_name,created_at,updated_at)
      SELECT 'a'||i,'u'||i,'a'||i,datetime('now'),datetime('now') FROM seq WHERE i<=1000;
    INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,
      conversation_id,display_name,request_key,created_at)
      SELECT 'b'||i,'u'||i,'u'||i,'a'||i,'n'||i,1,'g'||i,'a'||i,'req'||i,datetime('now') FROM seq WHERE i<=1000;
    DELETE FROM messages_fts_meta WHERE key='tokenizer_version';
    COMMIT;
  `);
  // Populate the search index before timing. Real inserts maintain it on every write.
  ensureMessageFtsIndex(db);
  if (process.argv.includes('--missing-fts')) db.exec('DELETE FROM messages_fts');
}

function verify(db) {
  const schema = new Set(db.prepare('SELECT name FROM sqlite_schema').all().map((row) => row.name));
  for (const name of [...indexes, 'personal_observation_event', 'pending_receipt_notifications']) assert(schema.has(name), name);
  assert(!schema.has('conversation_events_message'));
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  const count = (sql) => db.prepare('SELECT COUNT(*) AS n FROM ' + sql).get().n;
  assert.equal(count('agent_profiles'), 1000);
  assert.equal(count('personal_agent_bindings'), 1000);
  assert.equal(count('conversation_historical_readers'), 50000);
  assert.equal(count("messages WHERE content='body-'||substr(id,2)"), 50000);
  assert.equal(count('message_receipts WHERE status=CAST(substr(message_id,2) AS INTEGER)%3'), 50000);
  assert.equal(count('messages_fts'), 50000);
  assert.equal(count('conversation_events'), 1000000);
  assert.equal(count("conversation_events INDEXED BY conversation_events_created WHERE event_type='message.created'"), 50000);
  assert.equal(count('pending_receipt_notifications'), 0);
}

try {
  const old = openDatabase(file);
  try {
    seed(old);
  } finally {
    old.close();
  }
  console.log(JSON.stringify({ phase: 'before', ...sizes() }));
  for (const phase of ['upgrade', 'restart']) {
    const start = performance.now();
    const db = openDatabase(file);
    const openMs = Math.round(performance.now() - start);
    const opened = sizes();
    try {
      verify(db);
    } finally {
      db.close();
    }
    console.log(JSON.stringify({ phase, openMs, opened, closed: sizes(), verified: true }));
  }
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
