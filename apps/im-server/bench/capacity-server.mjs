// Child process of capacity.mjs. No credentials or files are shared with a running IM.
import { randomUUID } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { ensureMessageFtsIndex } from '../lib/lexical-search.js';
import { createServer } from '../lib/server.js';
import { digest } from '../lib/identity.js';
import { transaction } from '../lib/context.js';

if (!process.send) throw Error('Run bench/capacity.mjs');
const [dir, userCount, streams, mode, history] = process.argv.slice(2);
const count = Number(userCount);
const app = await createServer({
  dbPath: join(dir, 'capacity.db'),
  publicUrl: 'http://127.0.0.1',
  jwtSecret: randomUUID(),
  uploadDir: join(dir, 'uploads'),
  mailer: null,
  usage: {},
});
const { db, identity } = app.im;
const now = new Date().toISOString();
const users =
  db.prepare(`INSERT INTO users(id,username,display_name,owner_id,password_hash,membership_status,timezone,created_at)
  VALUES (?,?,?,?,?,'active','Asia/Shanghai',?)`);
const session = db.prepare(`INSERT INTO auth_sessions(session_id,user_id,epoch,refresh_hash,browser_session,expires_at)
  VALUES (?,?,0,?,1,unixepoch()+3600)`);
const chat = db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES(?,?,'direct',?)");
const member = db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)');
const tokens = [],
  cookies = [],
  runtime = [];
transaction(db, () => {
  for (let i = 0; i < count; i++) {
    const id = 'u' + i,
      sid = randomUUID(),
      cookie = randomUUID();
    users.run(id, id, id, id, 'synthetic', now);
    session.run(sid, id, digest(cookie));
    if (mode === 'pure') cookies.push(sid + '.' + cookie);
    else tokens.push(identity.browserSession(sid + '.' + cookie).access_token);
  }
  function direct(id, a, b, created = now) {
    chat.run(id, id, created);
    member.run(id, a);
    member.run(id, b);
  }
  for (let i = 0; i < count; i++) direct('dm' + i, 'u' + i, 'u' + ((i + 1) % count));
  for (let i = 0; i < Number(streams); i++) {
    const owner = 'u' + i,
      node = 'node' + i,
      agent = 'bot' + i,
      key = randomUUID();
    runtime.push(key);
    db.prepare('INSERT INTO nodes(node_id,owner_id,node_name) VALUES(?,?,?)').run(node, owner, node);
    db.prepare('INSERT INTO node_binding_state(node_id,node_epoch,runtime_token_hash,owner_id) VALUES(?,1,?,?)').run(
      node,
      digest(key),
      owner,
    );
    users.run(agent, 'agent:' + agent, agent, owner, null, now);
    direct('stream' + i, owner, agent);
  }
  if (mode === 'agent') {
    // Keep the owner in the active stream. Distribute other senders over those same Agents.
    for (let i = Number(streams); i < count; i++) direct('inbox' + i, 'u' + i, 'bot' + (i % streams));
  }
  if (mode === 'history') {
    const old = db.prepare(`INSERT INTO messages(id,conversation_id,sender_user_id,content,delivery_status,created_at)
      VALUES (?,?,?,'past message','completed',?)`);
    for (let j = 0; j < Number(history); j++) {
      const i = j % count;
      const offset = 1 + ((1 + Math.floor(j / count)) % (count - 1));
      const created = new Date(Date.parse(now) - (j + 1) * 60000).toISOString();
      direct('past' + j, 'u' + i, 'u' + ((i + offset) % count), created);
      old.run('old' + j, 'past' + j, 'u' + i, created);
    }
  }
});
if (mode === 'history') ensureMessageFtsIndex(db);
const url = await app.listen({ host: '127.0.0.1', port: 0 });
const lag = monitorEventLoopDelay({ resolution: 10 });
lag.enable();
process.send({ url, tokens, runtime, cookies });
process.on('message', (command) => {
  if (command === 'start') {
    lag.reset();
    process.send({ ready: app.im.gateway.browsers.size });
    return;
  }
  if (command === 'group') {
    transaction(db, () => {
      db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('group','Group','group',?)").run(now);
      for (let i = 0; i < count; i++) member.run('group', 'u' + i);
    });
    process.send({ created: true });
    return;
  }
  const n = (sql) => db.prepare(sql).get().n;
  process.send({
    sockets: app.im.gateway.browsers.size,
    nodes: app.im.gateway.nodes.size,
    delivered: n('SELECT count(*) n FROM message_receipts WHERE status=1'),
    messages: n("SELECT count(*) n FROM messages WHERE sender_type='user' AND conversation_id NOT GLOB 'past*'"),
    history: n("SELECT count(*) n FROM conversations WHERE id GLOB 'past*'"),
    completedRelays: n(`SELECT count(DISTINCT m.id) n FROM messages m JOIN relay_tasks r ON r.message_id=m.id
      WHERE r.status='completed' AND r.receipt_status='completed' AND m.sender_type='user'`),
    deltas: n("SELECT count(*) n FROM conversation_events WHERE event_type='message.delta'"),
    complete: db
      .prepare("SELECT conversation_id,content FROM messages WHERE sender_type='agent' AND delivery_status='completed'")
      .all(),
    walMB: Math.ceil(statSync(join(dir, 'capacity.db-wal')).size / 1048576),
    synchronous: n('SELECT synchronous n FROM pragma_synchronous'),
    rssMB: Math.round(process.memoryUsage().rss / 1048576),
    loopP99ms: Math.round(lag.percentile(99) / 1e6),
    dbMB: Math.round(n('SELECT page_count*page_size n FROM pragma_page_count(),pragma_page_size()') / 1048576),
  });
});
process.on('disconnect', async () => {
  await app.close();
  process.exit(0);
});
