import { registerActiveUser } from './helpers/team-fixture.js';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { imHttpError, readWireError } from '@nano/product-contracts/im-http-error';
import { createServer } from '../src/server.js';

function makeDummyEnvelope() {
  return {
    version: 1 as const,
    algorithm: 'X25519-HKDF-SHA256-AES-256-GCM' as const,
    ephemeral_public_key: Buffer.alloc(32, 3).toString('base64'),
    salt: Buffer.alloc(32, 4).toString('base64'),
    nonce: Buffer.alloc(12, 5).toString('base64'),
    ciphertext: Buffer.alloc(48, 6).toString('base64'),
  };
}

const CTRIP_CLI_BINDING = {
  kind: 'cli' as const,
  command: 'node',
  args_prefix: ['/opt/skills/nano-pa-ecosystem/scripts/ctrip-query.mjs'],
  delivery: 'env' as const,
  env_names: ['CTRIP_API_KEY'],
};

const AMAP_MCP_BINDING = {
  kind: 'mcp_http' as const,
  origin: 'https://mcp.amap.com',
  path_prefix: '/mcp',
};

describe('Credential Requests real Fastify HTTP 422/409 contract, absolute URL, and preemptive expiry wake', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length) {
      await closers.pop()!();
    }
  });

  async function bootTestServer() {
    const dir = mkdtempSync(join(tmpdir(), 'im-cred-http-'));
    const publicUrl = 'https://im.example.test';
    const app = await createServer({
      dbPath: join(dir, 'im.db'),
      jwtSecret: 'test-secret-0123456789abcdef0123456789abcdef',
      publicUrl,
      authConfig: { githubEnabled: false, googleEnabled: false, inviteOnly: false },
    });
    const ctx = app.im;
    closers.push(async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const created = await registerActiveUser(ctx.identity, 'owner_http', 'Pass1234!', 'Owner HTTP');
    ctx.db.prepare("UPDATE users SET membership_status='active', personal_space_enabled=1 WHERE id=?").run(created.user.id);
    const token = created.access_token;
    const ownerUser = ctx.db.prepare('SELECT * FROM users WHERE id=?').get(created.user.id) as Record<string, unknown>;
    const pub = generateKeyPairSync('x25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

    const nowIso = new Date().toISOString();
    ctx.db.prepare(
      `INSERT INTO nodes(node_id,node_name,owner_id,status,agent_count,version,last_heartbeat_at)
       VALUES('node-http','Node HTTP',?,'online',1,'1.0',?)`,
    ).run(ownerUser.owner_id, nowIso);
    ctx.db.prepare(
      `INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node-http',?,1)`,
    ).run(ownerUser.owner_id);
    ctx.db.prepare(
      `INSERT INTO node_credential_keys(node_id,owner_id,key_id,algorithm,public_key,updated_at)
       VALUES('node-http',?,'sha256:http-key-v1','X25519-HKDF-SHA256-AES-256-GCM',?,?)`,
    ).run(ownerUser.owner_id, pub, nowIso);
    ctx.db.prepare(
      `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,tool_allowlist_json,workspace_root,work_mode,created_at,updated_at)
       VALUES('pa-http',?,'node-http','PA HTTP','[]','/tmp','single_thread',?,?)`,
    ).run(ownerUser.owner_id, nowIso, nowIso);

    const paUser = ctx.messaging.agentUser('pa-http');
    const dmId = 'dm-http';
    ctx.db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES(?,'PA DM','direct',?)").run(dmId, nowIso);
    ctx.db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run(dmId, ownerUser.id);
    ctx.db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run(dmId, paUser.id);
    const dm = { id: dmId };
    ctx.db.prepare(
      `INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,initial_goal,created_at)
       VALUES('bind-http',?,?, 'pa-http', 'node-http', 1, ?, 'PA HTTP', 'create-http', 'active', NULL, ?)`,
    ).run(ownerUser.owner_id, ownerUser.id, dm.id, nowIso);
    ctx.db.prepare(`INSERT INTO pa_policies(binding_id) VALUES('bind-http')`).run();

    const ownerMsg = ctx.messaging.insertMessage(dm.id, String(ownerUser.id), 'user', '查询携程酒店', [], null, 'completed');
    const principal = { node_id: 'node-http', owner_id: String(ownerUser.owner_id), node_epoch: 1 };
    const rpcBase = { node_id: 'node-http', agent_id: 'pa-http', binding_id: 'bind-http', epoch: 1, lifecycle_revision: 1 };

    return { app, ctx, token, publicUrl, dm, ownerMsg, principal, rpcBase };
  }

  it('serializes 422 invalid key and 409 stale resubmit through Fastify with authoritative credential_request', async () => {
    const { app, ctx, token, publicUrl, dm, ownerMsg, principal, rpcBase } = await bootTestServer();

    const card = ctx.credentialRequests!.create(principal, {
      ...rpcBase,
      consumer_id: 'cli.ctrip',
      credential_slot: 'api_key',
      delivery_mode: 'cli',
      target_display: 'node scripts/ctrip-query.mjs',
      target_binding: CTRIP_CLI_BINDING,
      title: '携程问道 API Key',
      description: '请填写携程 API Key',
      official_url: 'https://www.ctrip.com/wendao/openclaw',
      fields: [{ key: 'api_key', label: 'API Key', secret: true }],
      source_message_id: ownerMsg.id,
    });

    expect(card.conversation_url).toBe(`${publicUrl}/chat/${encodeURIComponent(dm.id)}`);

    // 1. Real Fastify HTTP 422 when node verification rejects invalid key.
    ctx.gateway.request = vi.fn(async () => ({
      status: 'failed',
      error_code: 'credential_verification_failed',
      message: '携程问道凭据校验未通过：无效 Key',
    })) as never;

    const invalidRes = await app.inject({
      method: 'POST',
      url: `/im/v1/credential-requests/${card.request_id}/submit`,
      headers: { authorization: `Bearer ${token}` },
      payload: { credential_key_id: 'sha256:http-key-v1', envelope: makeDummyEnvelope() },
    });
    expect(invalidRes.statusCode).toBe(422);
    const invalidJson = invalidRes.json();
    expect(() => imHttpError.parse(invalidJson)).not.toThrow();
    expect(readWireError(invalidJson)).toMatchObject({
      code: 'credential_verification_failed',
      message: '携程问道凭据校验未通过：无效 Key',
      credential_request: {
        request_id: card.request_id,
        status: 'pending',
        delivery_mode: 'cli',
        privacy_notice_kind: 'controlled_cli',
      },
    });

    // 2. Real Fastify HTTP 200 when node verifies valid key.
    ctx.gateway.request = vi.fn(async () => ({ status: 'verified' })) as never;
    const okRes = await app.inject({
      method: 'POST',
      url: `/im/v1/credential-requests/${card.request_id}/submit`,
      headers: { authorization: `Bearer ${token}` },
      payload: { credential_key_id: 'sha256:http-key-v1', envelope: makeDummyEnvelope() },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().credential_request.status).toBe('verified');

    // 3. Real Fastify HTTP 409 on stale resubmit of already-verified terminal card.
    const staleRes = await app.inject({
      method: 'POST',
      url: `/im/v1/credential-requests/${card.request_id}/submit`,
      headers: { authorization: `Bearer ${token}` },
      payload: { credential_key_id: 'sha256:http-key-v1', envelope: makeDummyEnvelope() },
    });
    expect(staleRes.statusCode).toBe(409);
    const staleJson = staleRes.json();
    expect(() => imHttpError.parse(staleJson)).not.toThrow();
    expect(readWireError(staleJson)).toMatchObject({
      code: 'credential_request_verified',
      credential_request: {
        request_id: card.request_id,
        status: 'verified',
      },
    });
  });

  it('writes durable expired wakeup on preemptive expiry during HTTP submit and cancel', async () => {
    const { app, ctx, token, ownerMsg, principal, rpcBase } = await bootTestServer();

    const cardSubmit = ctx.credentialRequests!.create(principal, {
      ...rpcBase,
      consumer_id: 'mcp.amap',
      credential_slot: 'api_key',
      delivery_mode: 'mcp',
      target_display: 'https://mcp.amap.com/mcp',
      target_binding: AMAP_MCP_BINDING,
      title: '高德 Key',
      description: 'desc',
      fields: [{ key: 'api_key', label: 'Key', secret: true }],
      source_message_id: ownerMsg.id,
    });
    ctx.db.prepare('UPDATE credential_requests SET expires_at=? WHERE request_id=?').run('2020-01-01T00:00:00.000Z', cardSubmit.request_id);

    const expiredSubmit = await app.inject({
      method: 'POST',
      url: `/im/v1/credential-requests/${cardSubmit.request_id}/submit`,
      headers: { authorization: `Bearer ${token}` },
      payload: { credential_key_id: 'sha256:http-key-v1', envelope: makeDummyEnvelope() },
    });
    expect(expiredSubmit.statusCode).toBe(409);
    expect(readWireError(expiredSubmit.json())).toMatchObject({
      code: 'credential_request_expired',
      credential_request: { request_id: cardSubmit.request_id, status: 'expired' },
    });
    const wake1 = ctx.db
      .prepare('SELECT payload_json FROM pa_source_events WHERE dedupe_key=?')
      .get(`cred_req:${cardSubmit.request_id}`) as { payload_json: string } | undefined;
    expect(wake1).toBeDefined();
    expect(JSON.parse(wake1!.payload_json)).toMatchObject({ outcome: 'expired', consumer_id: 'mcp.amap' });

    const cardCancel = ctx.credentialRequests!.create(principal, {
      ...rpcBase,
      consumer_id: 'mcp.didi',
      credential_slot: 'mcp_key',
      delivery_mode: 'mcp',
      target_display: 'https://mcp.didichuxing.com/mcp',
      target_binding: { kind: 'mcp_http' as const, origin: 'https://mcp.didichuxing.com', path_prefix: '/mcp' },
      title: '滴滴 Key',
      description: 'desc',
      fields: [{ key: 'mcp_key', label: 'Key', secret: true }],
      source_message_id: ownerMsg.id,
    });
    ctx.db.prepare('UPDATE credential_requests SET expires_at=? WHERE request_id=?').run('2020-01-01T00:00:00.000Z', cardCancel.request_id);

    const expiredCancel = await app.inject({
      method: 'POST',
      url: `/im/v1/credential-requests/${cardCancel.request_id}/cancel`,
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(expiredCancel.statusCode).toBe(409);
    expect(readWireError(expiredCancel.json())).toMatchObject({
      code: 'credential_request_expired',
      credential_request: { request_id: cardCancel.request_id, status: 'expired' },
    });
    const wake2 = ctx.db
      .prepare('SELECT payload_json FROM pa_source_events WHERE dedupe_key=?')
      .get(`cred_req:${cardCancel.request_id}`) as { payload_json: string } | undefined;
    expect(wake2).toBeDefined();
    expect(JSON.parse(wake2!.payload_json)).toMatchObject({ outcome: 'expired', consumer_id: 'mcp.didi' });
  });
});
