import { vi } from 'vitest';
import { Gateway, type Connection } from '../src/gateway.js';
import { personalFixture } from './personal-fixture.js';

/** Build an IM fixture spanning Web, Feishu, WeChat, owner_only, project, team, and external chats. */
export function createMatrixFixture() {
  const f = personalFixture();
  const { ctx, db, principal } = f;
  const now = new Date().toISOString();
  db.prepare("UPDATE users SET personal_space_enabled=1 WHERE id='u1'").run();
  db.prepare(
    "INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('o1','owner-binding','Owner','o1',?,'active')",
  ).run(now);

  const gateway = new Gateway(ctx);
  gateway.broadcast = vi.fn();
  gateway.send = vi.fn(() => true);
  gateway.nodes.set('n', principal as Connection);
  ctx.gateway = gateway as any;

  const addAgent = (agentId: string, scope: 'owner_only' | 'project' | 'team', name: string) => {
    db.prepare(
      `INSERT INTO agent_profiles(agent_id,owner_id,space_id,node_id,display_name,collaboration_scope,work_mode,is_stale,created_at,updated_at)
       VALUES(?,'o1','company:default','n',?,?,'global',0,?,?)`,
    ).run(agentId, name, scope, now, now);
    ctx.messaging.agentUser(agentId);
  };

  addAgent('priv-helper', 'owner_only', 'Private Helper');
  addAgent('proj-helper', 'project', 'Project Helper');
  addAgent('team-helper', 'team', 'Team Helper');

  const ownerOnlyDm = ctx.messaging.resolveTarget('a', 'agent:priv-helper');
  const projectDm = ctx.messaging.resolveTarget('a', 'agent:proj-helper');
  const teamDm = ctx.messaging.resolveTarget('a', 'agent:team-helper');

  // External colleague group (u1 + u2 + PA)
  db.prepare(
    "INSERT INTO conversations(id,title,type,visibility,space_id,created_at) VALUES('ext-group','External Group','group','private','company:default',?)",
  ).run(now);
  for (const uid of ['u1', 'u2', 'a1']) {
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('ext-group',?)").run(uid);
  }

  // Feishu channel + bound owner 1:1 DM + non-owner Feishu DM
  db.prepare(
    `INSERT INTO agent_channels VALUES('ch-feishu','o1','a','n','feishu',1,'{"app_id":"cli_app"}','fp-fs',1,'{"owner_open_id":"ou_owner"}','{}','key-fs',1,1,?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO conversations(id,title,type,owner_id,space_id,external_source,external_chat_id,config_agent_id,created_at)
     VALUES('feishu-owner-dm','Feishu Owner','direct','o1','company:default','feishu','feishu:cli_app:dm:ou_owner','a',?)`,
  ).run(now);
  for (const uid of ['u1', 'a1']) {
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('feishu-owner-dm',?)").run(uid);
  }

  db.prepare(
    `INSERT INTO conversations(id,title,type,owner_id,space_id,external_source,external_chat_id,config_agent_id,created_at)
     VALUES('feishu-stranger-dm','Feishu Stranger','direct','o1','company:default','feishu','feishu:cli_app:dm:ou_stranger','a',?)`,
  ).run(now);
  for (const uid of ['u1', 'a1']) {
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('feishu-stranger-dm',?)").run(uid);
  }

  // WeChat channel + bound owner 1:1 DM
  db.prepare(
    `INSERT INTO agent_channels VALUES('ch-wechat','o1','a','n','wechat',1,'{"bot_id":"wxbot_1","owner_user_id":"wxid_owner"}','fp-wx',1,'{}','{}','key-wx',1,1,?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO conversations(id,title,type,owner_id,space_id,external_source,external_chat_id,config_agent_id,created_at)
     VALUES('wechat-owner-dm','WeChat Owner','direct','o1','company:default','wechat','wechat:wxbot_1:dm:wxid_owner','a',?)`,
  ).run(now);
  for (const uid of ['u1', 'a1']) {
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('wechat-owner-dm',?)").run(uid);
  }

  return {
    ...f,
    gateway,
    destinations: {
      ownerWebDm: 'chat',
      ownerFeishuDm: 'feishu-owner-dm',
      ownerWechatDm: 'wechat-owner-dm',
      ownerOnlyDm,
      projectDm,
      teamDm,
      externalColleagueDm: 'peer',
      externalGroup: 'ext-group',
      feishuStrangerDm: 'feishu-stranger-dm',
    },
  };
}
