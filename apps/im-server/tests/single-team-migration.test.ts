import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { openDatabase } from '../src/db.js';
import { createServer } from '../src/server.js';

afterEach(() => vi.unstubAllEnvs());

function legacyDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'single-team-migration-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'im.db');
  const db = openDatabase(path);
  db.exec("DELETE FROM schema_migrations WHERE version='single-team-v1'; DROP TABLE IF EXISTS team_settings");
  return { db, path };
}

function human(db: DatabaseSync, id: string, status = 'none') {
  db.prepare(`INSERT INTO users(id,username,display_name,owner_id,password_hash,membership_status,created_at)
    VALUES(?,?,?,?,?,?,?)`).run(id, id, id, id, 'password-hash', status, '2026-01-01');
}

it('merges resource spaces without losing histories or changing private visibility, and reopens idempotently', () => {
  vi.stubEnv('IM_SOLO_MODE', '0');
  vi.stubEnv('IM_REGISTRATION_MODE', 'open');
  const { db, path } = legacyDatabase();
  human(db, 'owner');
  human(db, 'member');
  human(db, 'suspended', 'suspended');
  db.prepare(`INSERT INTO users(id,username,display_name,owner_id,password_hash,created_at)
    VALUES('runtime','agent:runtime','runtime','owner','hash','2000-01-01')`).run();
  for (const [id, space, time] of [
    ['older', 'company:default', '2026-01-01'],
    ['newer', 'personal:owner', '2026-01-02'],
  ]) {
    db.prepare(`INSERT INTO conversations(id,title,type,space_id,direct_key,visibility,created_at,last_message_at)
      VALUES(?,?,'direct',?,?,'private','2026-01-01',?)`).run(id, id, space, `${space}|owner|member`, time);
    db.prepare(`INSERT INTO messages(id,conversation_id,sender_user_id,content,delivery_status,created_at)
      VALUES(?,?,'owner',?,'completed',?)`).run(`m-${id}`, id, `history-${id}`, time);
    db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run(id, 'owner');
  }
  db.prepare(`INSERT INTO agent_profiles(agent_id,owner_id,display_name,space_id,collaboration_scope,created_at,updated_at)
    VALUES('private-agent','owner','Private','personal:owner','owner_only','then','then')`).run();
  db.prepare(`INSERT INTO task_graphs(graph_id,conversation_id,owner_id,space_id,root_title,revision,document_json,created_at,updated_at,updated_by)
    VALUES('task','newer','owner','personal:owner','Task',1,'{"schema_version":2}','then','then','owner')`).run();
  db.prepare(`INSERT INTO task_graph_mutation_receipts(space_id,actor_key,request_key,operation_hash,graph_id,result_json,created_at,conversation_id)
    VALUES('personal:owner','owner','request','hash','task','{}','then','newer')`).run();
  // Company directs created before personal spaces used a bare participant pair.
  db.prepare(`INSERT INTO conversations(id,title,type,space_id,direct_key,created_at,last_message_at)
    VALUES('bare','Bare','direct','company:default','owner|member','2026-01-01','2026-01-03')`).run();
  db.prepare(`INSERT INTO messages(id,conversation_id,sender_user_id,content,delivery_status,created_at)
    VALUES('m-bare','bare','owner','history-bare','completed','2026-01-03')`).run();
  db.close();

  for (let iteration = 0; iteration < 2; iteration++) {
    const migrated = openDatabase(path);
    try {
      expect(migrated.prepare('SELECT admin_id FROM company_initialization').get()).toEqual({ admin_id: 'owner' });
      expect(migrated.prepare("SELECT membership_status,is_company_admin FROM users WHERE id='owner'").get()).toEqual({ membership_status: 'active', is_company_admin: 1 });
      expect(migrated.prepare("SELECT membership_status FROM users WHERE id='member'").get()).toEqual({ membership_status: 'pending' });
      expect(migrated.prepare("SELECT membership_status FROM users WHERE id='suspended'").get()).toEqual({ membership_status: 'suspended' });
      expect(migrated.prepare('SELECT public_application_enabled FROM team_settings').get()).toEqual({ public_application_enabled: 1 });
      expect(migrated.prepare('SELECT id,space_id,direct_key,visibility FROM conversations ORDER BY id').all()).toEqual([
        { id: 'bare', space_id: 'company:default', direct_key: 'company:default|owner|member', visibility: 'private' },
        { id: 'newer', space_id: 'company:default', direct_key: null, visibility: 'private' },
        { id: 'older', space_id: 'company:default', direct_key: null, visibility: 'private' },
      ]);
      expect(migrated.prepare('SELECT content FROM messages ORDER BY id').all()).toEqual([{ content: 'history-bare' }, { content: 'history-newer' }, { content: 'history-older' }]);
      expect(migrated.prepare('SELECT count(*) AS n FROM conversation_participants').get()).toEqual({ n: 2 });
      expect(migrated.prepare('SELECT space_id,collaboration_scope FROM agent_profiles').get()).toEqual({ space_id: 'company:default', collaboration_scope: 'owner_only' });
      for (const table of ['task_graphs', 'task_graph_mutation_receipts']) {
        expect(migrated.prepare(`SELECT space_id FROM ${table}`).get()).toEqual({ space_id: 'company:default' });
      }
    } finally { migrated.close(); }
    vi.stubEnv('IM_REGISTRATION_MODE', 'closed');
  }
});

it.each([
  ['0', 'open', true, 1],
  ['0', '', true, 1],
  ['0', '  ', true, 1],
  ['1', 'open', true, 0],
  ['0', 'invite', true, 0],
  ['0', 'closed', true, 0],
  ['0', 'open', false, 0],
] as const)('initializes the application policy once (solo=%s, mode=%s, existing=%s)', (solo, mode, existing, expected) => {
  vi.stubEnv('IM_SOLO_MODE', solo);
  vi.stubEnv('IM_REGISTRATION_MODE', mode);
  const { db, path } = legacyDatabase();
  if (existing) {
    human(db, 'first');
    human(db, 'chosen', 'active');
    db.prepare("INSERT INTO company_initialization VALUES(1,'chosen','[\"chosen\"]')").run();
  }
  db.close();
  const migrated = openDatabase(path);
  try {
    expect(migrated.prepare('SELECT public_application_enabled FROM team_settings').get()).toEqual({ public_application_enabled: expected });
    expect(migrated.prepare('SELECT admin_id FROM company_initialization').get()).toEqual(existing ? { admin_id: 'chosen' } : undefined);
  } finally { migrated.close(); }
});

it('uses the actual server registration override before committing the migration', async () => {
  vi.stubEnv('IM_SOLO_MODE', '0');
  vi.stubEnv('IM_REGISTRATION_MODE', 'open');
  const { db, path } = legacyDatabase();
  human(db, 'owner');
  db.close();
  const app = await createServer({ dbPath: path, publicUrl: 'http://localhost', jwtSecret: 'single-team-test-secret', authConfig: { registrationMode: 'closed' } });
  try {
    const persisted = new DatabaseSync(path);
    try {
      expect(persisted.prepare('SELECT public_application_enabled FROM team_settings').get()).toEqual({ public_application_enabled: 0 });
    } finally { persisted.close(); }
  } finally { await app.close(); }
});

it('does not commit a migration when server authentication configuration is invalid', async () => {
  vi.stubEnv('IM_SOLO_MODE', '0');
  const { db, path } = legacyDatabase();
  human(db, 'owner');
  db.close();
  vi.stubEnv('IM_REGISTRATION_MODE', 'invalid');
  await expect(createServer({ dbPath: path, publicUrl: 'http://localhost', jwtSecret: 'single-team-test-secret' })).rejects.toThrow('invalid IM_REGISTRATION_MODE');
  const failed = new DatabaseSync(path);
  try {
    expect(failed.prepare("SELECT version FROM schema_migrations WHERE version='single-team-v1'").get()).toBeUndefined();
  } finally { failed.close(); }
  vi.stubEnv('IM_REGISTRATION_MODE', 'open');
  const retry = openDatabase(path);
  try {
    expect(retry.prepare('SELECT public_application_enabled FROM team_settings').get()).toEqual({ public_application_enabled: 1 });
  } finally { retry.close(); }
});

it('rolls back membership, resources and the migration marker when conversion fails, then allows a clean retry', () => {
  const { db, path } = legacyDatabase();
  human(db, 'owner');
  db.prepare("INSERT INTO conversations(id,title,space_id,created_at) VALUES('chat','Chat','personal:owner','then')").run();
  db.exec(`CREATE TRIGGER fail_space_conversion BEFORE UPDATE OF space_id ON conversations
    BEGIN SELECT RAISE(ABORT,'simulated conversion failure'); END`);
  db.close();
  expect(() => openDatabase(path)).toThrow('simulated conversion failure');
  const failed = new DatabaseSync(path);
  try {
    expect(failed.prepare("SELECT membership_status FROM users WHERE id='owner'").get()).toEqual({ membership_status: 'none' });
    expect(failed.prepare('SELECT * FROM company_initialization').all()).toEqual([]);
    expect(failed.prepare("SELECT version FROM schema_migrations WHERE version='single-team-v1'").get()).toBeUndefined();
    expect(failed.prepare("SELECT space_id FROM conversations WHERE id='chat'").get()).toEqual({ space_id: 'personal:owner' });
    failed.exec('DROP TRIGGER fail_space_conversion');
  } finally { failed.close(); }
  const retry = openDatabase(path);
  try {
    expect(retry.prepare("SELECT space_id FROM conversations WHERE id='chat'").get()).toEqual({ space_id: 'company:default' });
  } finally { retry.close(); }
});

it.each([false,true])('does not read retired registration settings for a brand-new instance (solo=%s)', soloMode => {
  vi.stubEnv('IM_REGISTRATION_MODE','obsolete');
  const db=openDatabase(':memory:',{soloMode});
  try { expect(db.prepare('SELECT public_application_enabled FROM team_settings').get()).toEqual({public_application_enabled:0}); }
  finally { db.close(); }
});
