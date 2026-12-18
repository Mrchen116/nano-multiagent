import { DatabaseSync } from 'node:sqlite';
import { createServer } from '../src/server.js';
import { all } from '../src/context.js';

export function fakeWs() {
  const sent: Record<string, unknown>[] = [];
  return {
    readyState: 1,
    OPEN: 1,
    sent,
    send(raw: string) {
      sent.push(JSON.parse(raw));
    },
    close() {},
  };
}

export async function seedTeamEnv() {
  const app = await createServer({ dbPath: ':memory:', jwtSecret: 'test-secret', publicUrl: 'https://im.example.test' });
  const db = app.im.db;
  const ts = new Date().toISOString();

  db.prepare(
    `INSERT INTO users(id,username,display_name,owner_id,password_hash,created_at,membership_status,personal_space_enabled)
     VALUES('u_owner','owner','Owner','u_owner','hash',?,'active',1),
           ('u_peer','peer','Peer','u_peer','hash',?,'active',1)`,
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version,relay_enabled,reporting_enabled)
     VALUES('node-1','u_owner','Mac1','online',?,3,'1.0',1,1),
           ('node-2','u_peer','Mac2','online',?,1,'1.0',1,1)`,
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node-1','u_owner',1),('node-2','u_peer',1)`,
  ).run();
  db.prepare(
    `INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status)
     VALUES('u_agent_a','agent:agent_a','Agent A','u_owner',?,'active'),
           ('u_agent_b','agent:agent_b','Agent B','u_owner',?,'active'),
           ('u_agent_d','agent:agent_d','Agent D','u_owner',?,'active'),
           ('u_pa_c','agent:pa_c','Peer PA','u_peer',?,'active')`,
  ).run(ts, ts, ts, ts);
  db.prepare(
    `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,collaboration_scope,space_id,created_at,updated_at)
     VALUES('agent_a','u_owner','node-1','Agent A','global','team','company:default',?,?),
           ('agent_b','u_owner','node-1','Agent B','global','team','company:default',?,?),
           ('agent_d','u_owner','node-1','Agent D','global','team','company:default',?,?),
           ('pa_c','u_peer','node-2','Peer PA','global','team','company:default',?,?)`,
  ).run(ts, ts, ts, ts, ts, ts, ts, ts);

  // Conversations: Group G (all members), Group G2 (owner + agent_b), PA C private chat
  db.prepare(
    `INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,visibility,created_at)
     VALUES('c_grp','Team Group','group','u_owner','u_owner','company:default','private',?),
           ('c_grp2','Second Group','group','u_owner','u_owner','company:default','private',?),
           ('c_pa_c','Peer PA','direct','u_peer','u_peer','company:default','private',?)`,
  ).run(ts, ts, ts);
  db.prepare(
    `INSERT INTO conversation_participants(conversation_id,user_id)
     VALUES('c_grp','u_owner'),('c_grp','u_peer'),('c_grp','u_agent_a'),('c_grp','u_agent_b'),('c_grp','u_agent_d'),('c_grp','u_pa_c'),
           ('c_grp2','u_owner'),('c_grp2','u_agent_b'),
           ('c_pa_c','u_peer'),('c_pa_c','u_pa_c')`,
  ).run();
  db.prepare(
    `INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at)
     VALUES('b_pa_c','u_peer','u_peer','pa_c','node-2',1,'c_pa_c','Peer PA','rk-c','active',?)`,
  ).run(ts);
  db.prepare("INSERT INTO pa_binding_scopes(binding_id,collaboration_scope) VALUES('b_pa_c','team')").run();
  db.prepare("INSERT INTO pa_policies(binding_id,revision,excluded_json) VALUES('b_pa_c',1,'[]')").run();

  const conn1 = {
    node_id: 'node-1',
    owner_id: 'u_owner',
    node_epoch: 1,
    registered: true,
    socket: fakeWs() as unknown as import('ws').WebSocket,
    agents: new Set(['agent_a', 'agent_b', 'agent_d']),
  };
  const conn2 = {
    node_id: 'node-2',
    owner_id: 'u_peer',
    node_epoch: 1,
    registered: true,
    socket: fakeWs() as unknown as import('ws').WebSocket,
    agents: new Set(['pa_c']),
  };
  app.im.gateway.nodes.set('node-1', conn1 as never);
  app.im.gateway.nodes.set('node-2', conn2 as never);

  const ownerWs = fakeWs();
  const peerWs = fakeWs();
  app.im.gateway.browsers.add({ socket: ownerWs as never, userId: 'u_owner', sessionId: 's_owner', cursor: 0, ready: true } as never);
  app.im.gateway.browsers.add({ socket: peerWs as never, userId: 'u_peer', sessionId: 's_peer', cursor: 0, ready: true } as never);
  app.im.gateway.validBrowserSessionIds = () => new Set(['s_owner', 's_peer']);

  return { app, db, ts, conn1, conn2, ownerWs, peerWs };
}

export function noticeMessages(db: DatabaseSync, conversationId: string) {
  return all(
    db,
    `SELECT id, content, thread_root_id, system_notice_json
     FROM messages
     WHERE conversation_id=? AND sender_type='system'
       AND json_extract(system_notice_json,'$.kind')='agent_processing_failed'
     ORDER BY rowid ASC`,
    conversationId,
  );
}
