import { CredentialRequestsService } from '../src/credential-requests.js';
import { personalFixture } from './personal-fixture.js';

export function makeDummyEnvelope() {
  return {
    version: 1 as const,
    algorithm: 'X25519-HKDF-SHA256-AES-256-GCM' as const,
    ephemeral_public_key: Buffer.alloc(32, 1).toString('base64'),
    salt: Buffer.alloc(32, 2).toString('base64'),
    nonce: Buffer.alloc(12, 3).toString('base64'),
    ciphertext: Buffer.alloc(48, 4).toString('base64'),
  };
}

export const AMAP_MCP_BINDING = {
  kind: 'mcp_http' as const,
  origin: 'https://mcp.amap.com',
  path_prefix: '/mcp',
};

export const CLI_BINDING = {
  kind: 'cli' as const,
  command: 'node',
  args_prefix: ['/opt/skills/ctrip-query.mjs'],
  delivery: 'env' as const,
  env_names: ['CTRIP_API_KEY'],
};

export function setupCredentialRequestsFixture() {
  const f = personalFixture();
  const credSvc = new CredentialRequestsService(f.ctx);
  f.ctx.credentialRequests = credSvc;
  const at = new Date().toISOString();
  f.db
    .prepare(
      "INSERT INTO node_credential_keys(node_id, owner_id, key_id, algorithm, public_key, updated_at) VALUES('n','o1','sha256:key-v1','X25519-HKDF-SHA256-AES-256-GCM','pub-v1',?)",
    )
    .run(at);

  // Seed PA DM message and PA group messages (owner & non-owner).
  const ownerDmMsg = f.ctx.messaging.insertMessage('chat', 'u1', 'user', '帮我查路线', [], 'k-dm-1', 'completed');
  f.db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('grp','Team','group',?)").run(at);
  for (const uid of ['u1', 'u2', 'a1']) {
    f.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('grp',?)").run(uid);
  }
  const ownerGroupMsg = f.ctx.messaging.insertMessage('grp', 'u1', 'user', '<mention type="user" target_id="a1" /> 查高德', [], 'k-grp-1', 'completed');
  const nonOwnerGroupMsg = f.ctx.messaging.insertMessage('grp', 'u2', 'user', '<mention type="user" target_id="a1" /> 帮我配 Key', [], 'k-grp-2', 'completed');

  // Seed an ordinary Agent ('ord') owned by 'o1' on node 'n', with:
  // - 1:1 owner direct chat ('ord-dm')
  // - 1:1 non-owner direct chat ('ord-other-dm')
  // - group chat ('ord-grp')
  f.db
    .prepare(
      `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,tool_allowlist_json,workspace_root,work_mode,created_at,updated_at)
       VALUES('ord','o1','n','Coder Agent','[]','/tmp','single_thread',?,?)`,
    )
    .run(at, at);
  const ordUser = f.ctx.messaging.agentUser('ord');
  f.db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('ord-dm','Coder DM','direct',?)").run(at);
  for (const uid of ['u1', ordUser.id]) {
    f.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('ord-dm',?)").run(uid);
  }
  f.db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('ord-other-dm','Other DM','direct',?)").run(at);
  for (const uid of ['u2', ordUser.id]) {
    f.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('ord-other-dm',?)").run(uid);
  }
  f.db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('ord-grp','Coder Group','group',?)").run(at);
  for (const uid of ['u1', 'u2', ordUser.id]) {
    f.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('ord-grp',?)").run(uid);
  }

  const ordOwnerMsg = f.ctx.messaging.insertMessage('ord-dm', 'u1', 'user', '连接高德 MCP', [], 'k-ord-1', 'completed');
  const ordOtherMsg = f.ctx.messaging.insertMessage('ord-other-dm', 'u2', 'user', '帮我配 Key', [], 'k-ord-2', 'completed');
  const ordGroupMsg = f.ctx.messaging.insertMessage('ord-grp', 'u1', 'user', '群里配 Key', [], 'k-ord-3', 'completed');

  const ownerUser = { id: 'u1', owner_id: 'o1' };
  const otherUser = { id: 'u2', owner_id: 'o2' };
  return {
    ...f,
    credSvc,
    ownerDmMsg,
    ownerGroupMsg,
    nonOwnerGroupMsg,
    ordOwnerMsg,
    ordOtherMsg,
    ordGroupMsg,
    ownerUser,
    otherUser,
  };
}
