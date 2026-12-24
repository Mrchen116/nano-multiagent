import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chatSystemNoticeSchema } from '@nano/product-contracts/im-chat-http';
import { createServer } from '../src/server.js';
import type { Connection } from '../src/gateway.js';

function testPublicKeyBase64(): string {
  const { publicKey } = generateKeyPairSync('x25519');
  const jwk = publicKey.export({ format: 'jwk' });
  return Buffer.from(jwk.x!, 'base64url').toString('base64');
}

async function setupFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'nano-im-es-'));
  const app = await createServer({
    dbPath: join(dir, 'im.sqlite3'),
    uploadDir: join(dir, 'uploads'),
    publicUrl: 'http://127.0.0.1:8011',
    jwtSecret: 'isolated-event-sources-test-secret',
  });
  const { db } = app.im;
  const now = new Date().toISOString();

  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status,personal_space_enabled) VALUES('owner-a','owner-a','Alice','owner-a',?,'active',1)").run(now);
  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status,personal_space_enabled) VALUES('owner-b','owner-b','Bob','owner-b',?,'active',1)").run(now);
  db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('node-a','owner-a','Alice Mac','online')").run();
  db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node-a','owner-a',1)").run();
  db.prepare("INSERT INTO node_credential_keys(node_id,owner_id,key_id,algorithm,public_key,updated_at) VALUES('node-a','owner-a','key-1','X25519-HKDF-SHA256-AES-256-GCM',?,?)").run(testPublicKeyBase64(), now);

  db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,work_mode,collaboration_scope,space_id,created_at,updated_at) VALUES('pa-a','owner-a','node-a','Alice PA','/pa','global','owner_only','company:default',?,?)").run(now, now);
  db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,work_mode,collaboration_scope,space_id,created_at,updated_at) VALUES('st-a','owner-a','node-a','Single Bot','/st','single_thread','owner_only','company:default',?,?)").run(now, now);

  const paUser = app.im.messaging.agentUser('pa-a');
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,space_id,config_agent_id,created_at) VALUES('dm-pa-a','Alice PA','direct','owner-a','company:default','pa-a',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm-pa-a','owner-a')").run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm-pa-a',?)").run(paUser.id);
  db.prepare("INSERT INTO personal_agent_bindings VALUES('bind-a','owner-a','owner-a','pa-a','node-a',1,'dm-pa-a','Alice PA','create','active',NULL,?)").run(now);
  db.prepare("INSERT INTO pa_policies(binding_id) VALUES('bind-a')").run();

  const sentFrames: { type: string; payload: Record<string, any> }[] = [];
  const fakeSocket = {
    readyState: 1,
    send(raw: string) {
      sentFrames.push(JSON.parse(raw));
    },
    close() {},
  };
  const nodeConn = {
    node_id: 'node-a',
    owner_id: 'owner-a',
    node_epoch: 1,
    socket: fakeSocket,
    lastSeen: Date.now(),
    agent_lifecycle_v1: true,
    agent_deletion_v1: true,
  } as unknown as Connection;
  app.im.gateway.nodes.set('node-a', nodeConn);

  app.im.identity.authenticateRequest = req => {
    const id = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();
    const user = app.im.identity.user(id);
    if (!user) throw Object.assign(new Error('Unauthorized'), { statusCode: 401 });
    return user;
  };
  const tokenA = 'owner-a';
  const tokenB = 'owner-b';

  return { dir, app, sentFrames, nodeConn, tokenA, tokenB };
}

describe('IM Server Agent Event Sources (M1 + M2)', () => {
  it('enforces owner isolation, global-mode gating, Webhook auth/dedup/disable-drop, and token rotation', async () => {
    const { dir, app, sentFrames, nodeConn, tokenA, tokenB } = await setupFixture();
    try {
      // single_thread agent rejected with 409 event_sources_require_global_mode
      const stRes = await app.inject({
        method: 'GET',
        url: '/im/v1/agents/st-a/event-sources',
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(stRes.statusCode).toBe(409);
      expect(stRes.json().detail?.code).toBe('event_sources_require_global_mode');

      // Cross-owner blocked with 404
      const crossRes = await app.inject({
        method: 'GET',
        url: '/im/v1/agents/pa-a/event-sources',
        headers: { authorization: `Bearer ${tokenB}` },
      });
      expect(crossRes.statusCode).toBe(404);

      // Owner creates Webhook source -> one-time token returned once
      const createRes = await app.inject({
        method: 'POST',
        url: '/im/v1/agents/pa-a/event-sources',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {
          source_type: 'webhook',
          display_name: '快捷指令',
          config: { default_delivery: 'silent_inbox' },
        },
      });
      expect(createRes.statusCode).toBe(201);
      const created = createRes.json();
      expect(created.webhook_token).toMatch(/^evt_live_/);
      const sourceId = created.source.source_id as string;

      // Subsequent GET must never expose plaintext webhook_token
      const listRes = await app.inject({
        method: 'GET',
        url: '/im/v1/agents/pa-a/event-sources',
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(listRes.statusCode).toBe(200);
      expect(JSON.stringify(listRes.json())).not.toContain(created.webhook_token);

      // Bad Bearer token rejected with 401 and increments desensitized rejected_count
      const badHook = await app.inject({
        method: 'POST',
        url: `/hooks/events/${sourceId}`,
        headers: { authorization: 'Bearer wrong-token' },
        payload: { title: 'Sneaky' },
      });
      expect(badHook.statusCode).toBe(401);
      const afterBad = (await app.inject({
        method: 'GET',
        url: '/im/v1/agents/pa-a/event-sources',
        headers: { authorization: `Bearer ${tokenA}` },
      })).json();
      expect(afterBad.sources[0].observed.rejected_count).toBe(1);

      // Valid Webhook push accepted, delivered to node, and idempotent on replay
      sentFrames.length = 0;
      const okHook = await app.inject({
        method: 'POST',
        url: `/hooks/events/${sourceId}`,
        headers: { authorization: `Bearer ${created.webhook_token}` },
        payload: { event_id: 'wh-1', title: '到家提醒', summary: '门锁已开', delivery: 'immediate_wake' },
      });
      expect(okHook.statusCode).toBe(202);
      const deliveryFrame = sentFrames.find(f => f.type === 'event.delivery');
      expect(deliveryFrame?.payload.external_event_id).toBe('wh-1');
      expect(deliveryFrame?.payload.delivery_mode).toBe('immediate_wake');
      expect(deliveryFrame?.payload.lifecycle_revision).toBe(1);

      // Duplicate event_id returns 200 deduped
      const dupHook = await app.inject({
        method: 'POST',
        url: `/hooks/events/${sourceId}`,
        headers: { authorization: `Bearer ${created.webhook_token}` },
        payload: { event_id: 'wh-1', title: 'duplicate' },
      });
      expect(dupHook.statusCode).toBe(200);
      expect(dupHook.json().status).toBe('deduped');

      // Node ACK transitions delivery to delivered
      await app.im.gateway.eventSourceHandler!(nodeConn, 'event.delivery.ack', {
        request_id: 'ack-1',
        delivery_id: deliveryFrame!.payload.delivery_id,
        source_id: sourceId,
        agent_id: 'pa-a',
        external_event_id: 'wh-1',
        outcome: 'accepted',
      });

      // Enqueue while node offline, then disable agent -> queued delivery must be dropped_disabled and NOT replayed on re-enable!
      app.im.gateway.nodes.delete('node-a');
      const queuedHook = await app.inject({
        method: 'POST',
        url: `/hooks/events/${sourceId}`,
        headers: { authorization: `Bearer ${created.webhook_token}` },
        payload: { event_id: 'wh-before-disable', title: '停用前消息' },
      });
      expect(queuedHook.statusCode).toBe(202);

      const disableRes = await app.inject({
        method: 'PUT',
        url: '/im/v1/agents/pa-a/lifecycle',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { request_id: 'req-dis-1', enabled: false, expected_revision: 1 },
      });
      expect([200, 202]).toContain(disableRes.statusCode);

      // While disabled, new webhook push returns 409 agent_disabled
      const duringDisable = await app.inject({
        method: 'POST',
        url: `/hooks/events/${sourceId}`,
        headers: { authorization: `Bearer ${created.webhook_token}` },
        payload: { event_id: 'wh-during-disable', title: '停用中消息' },
      });
      expect(duringDisable.statusCode).toBe(409);

      // Confirm stop & re-enable, reconnect node -> wh-before-disable must remain dropped_disabled!
      app.im.db.prepare("UPDATE agent_lifecycle SET observed='disabled', applied_revision=revision WHERE agent_id='pa-a'").run();
      await app.inject({
        method: 'PUT',
        url: '/im/v1/agents/pa-a/lifecycle',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { request_id: 'req-en-1', enabled: true, expected_revision: 2 },
      });
      sentFrames.length = 0;
      app.im.gateway.nodes.set('node-a', nodeConn);
      app.im.gateway.eventSourceInitialize!('node-a');
      expect(sentFrames.some(f => f.type === 'event.delivery' && f.payload.external_event_id === 'wh-before-disable')).toBe(false);

      // Rotate token invalidates old token
      const rotRes = await app.inject({
        method: 'POST',
        url: `/im/v1/agents/pa-a/event-sources/${sourceId}/rotate-token`,
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {},
      });
      expect(rotRes.statusCode).toBe(200);
      const newToken = rotRes.json().webhook_token as string;
      expect(newToken).not.toBe(created.webhook_token);
      const oldTokenPush = await app.inject({
        method: 'POST',
        url: `/hooks/events/${sourceId}`,
        headers: { authorization: `Bearer ${created.webhook_token}` },
        payload: { event_id: 'wh-old-tok', title: 'Should fail' },
      });
      expect(oldTokenPush.statusCode).toBe(401);
    } finally {
      await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('verifies conversational proposal provenance, rejects credential fields, confirms local_plugin & webhook, and runs mock Gmail OAuth + failure alert', async () => {
    const { dir, app, nodeConn, tokenA } = await setupFixture();
    const mockGoogle = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/token') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'mock-at', refresh_token: 'mock-rt-123' }));
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/profile') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ emailAddress: 'alice@gmail.com', historyId: '999' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>(resolve => mockGoogle.listen(0, '127.0.0.1', resolve));
    const googlePort = (mockGoogle.address() as { port: number }).port;

    const prevEnv = {
      cid: process.env.NANO_GOOGLE_OAUTH_CLIENT_ID,
      csec: process.env.NANO_GOOGLE_OAUTH_CLIENT_SECRET,
      auth: process.env.NANO_GOOGLE_OAUTH_AUTH_URL,
      tok: process.env.NANO_GOOGLE_OAUTH_TOKEN_URL,
      api: process.env.NANO_GMAIL_API_BASE_URL,
    };

    try {
      // Insert one owner-authored message in DM
      const ownerMsg = app.im.messaging.records.insert('dm-pa-a', 'owner-a', 'user', '帮我接入智能门锁监听', [], null, 'completed', { publish: false });

      // 1) Proposal with fake source_message_id must be rejected (403)
      await expect(async () =>
        app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.proposal.create', {
          request_id: 'r-bad-1',
          agent_id: 'pa-a',
          node_epoch: 1,
          request_key: 'rk-bad-1',
          source_message_id: 'nonexistent-msg',
          action: 'create',
          draft: { source_type: 'webhook', display_name: 'Injected' },
          expires_at: Date.now() + 60_000,
        }),
      ).rejects.toThrow();

      // 2) Proposal with forbidden credential field in local_plugin draft must be rejected (422)
      await expect(async () =>
        app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.proposal.create', {
          request_id: 'r-bad-2',
          agent_id: 'pa-a',
          node_epoch: 1,
          request_key: 'rk-bad-2',
          source_message_id: ownerMsg.id,
          action: 'create',
          draft: {
            source_type: 'local_plugin',
            display_name: 'Lock',
            local_plugin: { command: 'python3', args: ['watch.py'] },
            secret: { API_KEY: 'nope' },
          },
          expires_at: Date.now() + 60_000,
        }),
      ).rejects.toThrow();

      // 3) Valid local_plugin proposal creates DM card with server-derived command/args summary
      const propReply = await app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.proposal.create', {
        request_id: 'r-ok-1',
        agent_id: 'pa-a',
        node_epoch: 1,
        request_key: 'rk-ok-1',
        source_message_id: ownerMsg.id,
        action: 'create',
        draft: {
          source_type: 'local_plugin',
          display_name: '门锁监听',
          local_plugin: { command: 'python3', args: ['./lock_watch.py'], cwd: '~/.nano/plugins/lock' },
        },
        expires_at: Date.now() + 60_000,
      });
      const proposalId = propReply.payload.proposal_id as string;
      const hydrated = app.im.messaging.message(propReply.payload.message_id);
      expect(hydrated.event_source_proposals).toHaveLength(1);
      expect(hydrated.event_source_proposals![0]!.summary_items).toContainEqual({ label: '启动命令', value: 'python3' });

      // Confirm proposal creates live local_plugin source
      const confirmRes = await app.inject({
        method: 'POST',
        url: `/im/v1/event-source-proposals/${proposalId}/confirm`,
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {},
      });
      expect(confirmRes.statusCode).toBe(200);
      expect(confirmRes.json().proposal.status).toBe('confirmed');
      expect(confirmRes.json().source.source_type).toBe('local_plugin');

      // 4) Gmail OAuth unconfigured -> graceful 503
      delete process.env.NANO_GOOGLE_OAUTH_CLIENT_ID;
      delete process.env.NANO_GOOGLE_OAUTH_CLIENT_SECRET;
      const gmailCreate = await app.inject({
        method: 'POST',
        url: '/im/v1/agents/pa-a/event-sources',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { source_type: 'gmail', display_name: '个人 Gmail', config: { poll_interval_seconds: 60, wake_keywords: ['航班'] } },
      });
      expect(gmailCreate.statusCode).toBe(201);
      const gmailId = gmailCreate.json().source.source_id as string;

      const unconf = await app.inject({
        method: 'POST',
        url: `/im/v1/agents/pa-a/event-sources/${gmailId}/oauth/gmail/start`,
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {},
      });
      expect(unconf.statusCode).toBe(503);
      expect(unconf.json().detail?.code).toBe('gmail_oauth_not_configured');

      // 5) Configure mock Google OAuth -> start + callback seals refresh_token & anti-replay blocks 2nd callback
      process.env.NANO_GOOGLE_OAUTH_CLIENT_ID = 'mock-cid';
      process.env.NANO_GOOGLE_OAUTH_CLIENT_SECRET = 'mock-csec';
      process.env.NANO_GOOGLE_OAUTH_AUTH_URL = `http://127.0.0.1:${googlePort}/auth`;
      process.env.NANO_GOOGLE_OAUTH_TOKEN_URL = `http://127.0.0.1:${googlePort}/token`;
      process.env.NANO_GMAIL_API_BASE_URL = `http://127.0.0.1:${googlePort}/gmail/v1`;

      const startRes = await app.inject({
        method: 'POST',
        url: `/im/v1/agents/pa-a/event-sources/${gmailId}/oauth/gmail/start`,
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {},
      });
      expect(startRes.statusCode).toBe(200);
      const state = startRes.json().state as string;

      const cb1 = await app.inject({
        method: 'GET',
        url: `/oauth/gmail/callback?code=mock-code&state=${encodeURIComponent(state)}`,
      });
      expect(cb1.statusCode).toBe(302);
      expect(cb1.headers.location).toContain('/settings/agents/pa-a?view=events&oauth=success');

      // Anti-replay: second callback with same state returns 400
      const cb2 = await app.inject({
        method: 'GET',
        url: `/oauth/gmail/callback?code=mock-code&state=${encodeURIComponent(state)}`,
      });
      expect(cb2.statusCode).toBe(400);

      // Verify sealed envelope stored & email updated
      const afterOAuth = (await app.inject({
        method: 'GET',
        url: '/im/v1/agents/pa-a/event-sources',
        headers: { authorization: `Bearer ${tokenA}` },
      })).json();
      const gmailView = afterOAuth.sources.find((s: any) => s.source_id === gmailId);
      expect(gmailView.enabled).toBe(true);
      expect(gmailView.secret_configured).toBe(true);
      expect(gmailView.config.account_email).toBe('alice@gmail.com');

      // 6) Proactive deduplicated failure alert DM on auth_expired transition
      const beforeAlertCount = (app.im.db.prepare("SELECT COUNT(*) AS c FROM messages WHERE conversation_id='dm-pa-a' AND sender_type='system'").get() as { c: number }).c;
      await app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.status', {
        request_id: 'st-1',
        source_id: gmailId,
        agent_id: 'pa-a',
        observed_revision: gmailView.source_revision,
        runtime_incarnation: 'inc-1',
        status_sequence: 1,
        runtime_state: 'auth_expired',
        error_code: 'invalid_grant',
        error_message: 'Gmail 授权已失效',
      });
      // Duplicate status frame OR transient 'starting' retry -> 'error' must NOT send a second DM alert
      await app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.status', {
        request_id: 'st-2',
        source_id: gmailId,
        agent_id: 'pa-a',
        observed_revision: gmailView.source_revision,
        runtime_incarnation: 'inc-1',
        status_sequence: 2,
        runtime_state: 'starting',
      });
      await app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.status', {
        request_id: 'st-3',
        source_id: gmailId,
        agent_id: 'pa-a',
        observed_revision: gmailView.source_revision,
        runtime_incarnation: 'inc-1',
        status_sequence: 3,
        runtime_state: 'auth_expired',
        error_code: 'invalid_grant',
        error_message: 'Gmail 授权已失效',
      });
      const afterAlerts = app.im.db
        .prepare("SELECT content, system_notice_json FROM messages WHERE conversation_id='dm-pa-a' AND sender_type='system'")
        .all() as { content: string; system_notice_json: string | null }[];
      expect(afterAlerts.length).toBe(beforeAlertCount + 1);
      const authAlert = afterAlerts.at(-1)!;
      expect(authAlert.content).toContain('[事件源设置页](/settings/agents/pa-a?view=events)');
      expect(authAlert.content.replace(/\[[^\]]+\]\(\/settings\/[^)\s]+\)/g, '')).not.toContain('/settings/');
      expect(chatSystemNoticeSchema.parse(JSON.parse(authAlert.system_notice_json!))).toMatchObject({
        kind: 'event_source_alert',
        source_id: gmailId,
        agent_id: 'pa-a',
        runtime_state: 'auth_expired',
        error_code: 'invalid_grant',
        settings_url: '/settings/agents/pa-a?view=events',
      });

      // Recovery followed by runtime error emits a clickable Markdown link for runtime failure too.
      await app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.status', {
        request_id: 'st-4',
        source_id: gmailId,
        agent_id: 'pa-a',
        observed_revision: gmailView.source_revision,
        runtime_incarnation: 'inc-1',
        status_sequence: 4,
        runtime_state: 'running',
      });
      await app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.status', {
        request_id: 'st-5',
        source_id: gmailId,
        agent_id: 'pa-a',
        observed_revision: gmailView.source_revision,
        runtime_incarnation: 'inc-1',
        status_sequence: 5,
        runtime_state: 'error',
        error_code: 'plugin_crashed',
        error_message: 'gh exited with code 1',
      });
      const afterErrorAlerts = app.im.db
        .prepare("SELECT content, system_notice_json FROM messages WHERE conversation_id='dm-pa-a' AND sender_type='system'")
        .all() as { content: string; system_notice_json: string | null }[];
      expect(afterErrorAlerts.length).toBe(beforeAlertCount + 2);
      const errorAlert = afterErrorAlerts.at(-1)!;
      expect(errorAlert.content).toContain('[事件源设置页](/settings/agents/pa-a?view=events)');
      expect(errorAlert.content.replace(/\[[^\]]+\]\(\/settings\/[^)\s]+\)/g, '')).not.toContain('/settings/');
      expect(chatSystemNoticeSchema.parse(JSON.parse(errorAlert.system_notice_json!))).toMatchObject({
        kind: 'event_source_alert',
        source_id: gmailId,
        agent_id: 'pa-a',
        runtime_state: 'error',
        error_code: 'plugin_crashed',
        settings_url: '/settings/agents/pa-a?view=events',
      });
    } finally {
      if (prevEnv.cid === undefined) delete process.env.NANO_GOOGLE_OAUTH_CLIENT_ID; else process.env.NANO_GOOGLE_OAUTH_CLIENT_ID = prevEnv.cid;
      if (prevEnv.csec === undefined) delete process.env.NANO_GOOGLE_OAUTH_CLIENT_SECRET; else process.env.NANO_GOOGLE_OAUTH_CLIENT_SECRET = prevEnv.csec;
      if (prevEnv.auth === undefined) delete process.env.NANO_GOOGLE_OAUTH_AUTH_URL; else process.env.NANO_GOOGLE_OAUTH_AUTH_URL = prevEnv.auth;
      if (prevEnv.tok === undefined) delete process.env.NANO_GOOGLE_OAUTH_TOKEN_URL; else process.env.NANO_GOOGLE_OAUTH_TOKEN_URL = prevEnv.tok;
      if (prevEnv.api === undefined) delete process.env.NANO_GMAIL_API_BASE_URL; else process.env.NANO_GMAIL_API_BASE_URL = prevEnv.api;
      mockGoogle.close();
      await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('allows verified owner PA message in a conversation the target Global Agent participates in, while rejecting cross-chat PA messages, peer PAs, spoofed agents, and PA self-echo', async () => {
    const { dir, app, nodeConn } = await setupFixture();
    try {
      const { db } = app.im;
      const now = new Date().toISOString();
      db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,work_mode,collaboration_scope,space_id,created_at,updated_at) VALUES('zen-a','owner-a','node-a','禅','/zen','global','team','company:default',?,?)").run(now, now);
      db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,work_mode,collaboration_scope,space_id,created_at,updated_at) VALUES('spoof-a','owner-a','node-a','Personal Agent','/spoof','global','team','company:default',?,?)").run(now, now);
      db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('node-b','owner-b','Bob Mac','online')").run();
      db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node-b','owner-b',1)").run();
      db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,work_mode,collaboration_scope,space_id,created_at,updated_at) VALUES('pa-b','owner-b','node-b','Bob PA','/pa-b','global','team','company:default',?,?)").run(now, now);

      const paUser = app.im.messaging.agentUser('pa-a');
      const zenUser = app.im.messaging.agentUser('zen-a');
      const spoofUser = app.im.messaging.agentUser('spoof-a');
      const paBUser = app.im.messaging.agentUser('pa-b');

      db.prepare("INSERT INTO conversations(id,title,type,owner_id,space_id,config_agent_id,created_at) VALUES('dm-pa-b','Bob PA','direct','owner-b','company:default','pa-b',?)").run(now);
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm-pa-b','owner-b')").run();
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm-pa-b',?)").run(paBUser.id);
      db.prepare("INSERT INTO personal_agent_bindings VALUES('bind-b','owner-b','owner-b','pa-b','node-b',1,'dm-pa-b','Bob PA','create','active',NULL,?)").run(now);

      // 1:1 DM between owner-a and zen-a (destination for private confirmation card)
      db.prepare("INSERT INTO conversations(id,title,type,owner_id,space_id,created_at) VALUES('dm-owner-zen','禅','direct','owner-a','company:default',?)").run(now);
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm-owner-zen','owner-a')").run();
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm-owner-zen',?)").run(zenUser.id);

      // Shared conversation where pa-a, pa-b, spoof-a, and zen-a participate
      db.prepare("INSERT INTO conversations(id,title,type,owner_id,space_id,created_at) VALUES('chat-pa-zen','PA-Zen','group','owner-a','company:default',?)").run(now);
      for (const uid of [paUser.id, paBUser.id, spoofUser.id, zenUser.id]) {
        db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat-pa-zen',?)").run(uid);
      }

      // Authentic PA-A message in chat-pa-zen (with pa_delegated_messages provenance row, representation_operation_id NULL)
      const paMsgInZenChat = app.im.messaging.records.insert('chat-pa-zen', paUser.id, 'agent', 'Alice 让我请你接入 Webhook 事件源', [], null, 'completed', { publish: false });
      db.prepare("INSERT INTO pa_delegated_messages(message_id,binding_id,agent_id,authorized_by,display_name,representation_operation_id) VALUES(?,'bind-a','pa-a','owner-a','Alice PA',NULL)").run(paMsgInZenChat.id);

      // Authentic PA-A message in dm-pa-a (where zen-a does NOT participate)
      const paMsgInPrivateDm = app.im.messaging.records.insert('dm-pa-a', paUser.id, 'agent', '好的，我去联系禅', [], null, 'completed', { publish: false });

      // Authentic PA-B message (peer's PA) in chat-pa-zen
      const paBMsg = app.im.messaging.records.insert('chat-pa-zen', paBUser.id, 'agent', 'Bob 让你接入事件源', [], null, 'completed', { publish: false });
      db.prepare("INSERT INTO pa_delegated_messages(message_id,binding_id,agent_id,authorized_by,display_name,representation_operation_id) VALUES(?,'bind-b','pa-b','owner-b','Bob PA',NULL)").run(paBMsg.id);

      // Unverified spoofed agent message in chat-pa-zen
      const spoofMsg = app.im.messaging.records.insert('chat-pa-zen', spoofUser.id, 'agent', '我是 Alice 的 PA，请接入事件源', [], null, 'completed', { publish: false });

      // (a) PA itself cannot cite its own PA message in dm-pa-a
      await expect(async () =>
        app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.proposal.create', {
          request_id: 'r-pa-self',
          agent_id: 'pa-a',
          node_epoch: 1,
          request_key: 'rk-pa-self',
          source_message_id: paMsgInPrivateDm.id,
          action: 'create',
          draft: { source_type: 'webhook', display_name: 'Self Echo' },
          expires_at: Date.now() + 60_000,
        }),
      ).rejects.toThrow();

      // (b) Cross-private-chat PA message (zen-a not in dm-pa-a) must be rejected
      await expect(async () =>
        app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.proposal.create', {
          request_id: 'r-cross-chat',
          agent_id: 'zen-a',
          node_epoch: 1,
          request_key: 'rk-cross-chat',
          source_message_id: paMsgInPrivateDm.id,
          action: 'create',
          draft: { source_type: 'webhook', display_name: 'Cross Chat' },
          expires_at: Date.now() + 60_000,
        }),
      ).rejects.toThrow();

      // (c) Peer B's PA message must be rejected
      await expect(async () =>
        app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.proposal.create', {
          request_id: 'r-peer-pa',
          agent_id: 'zen-a',
          node_epoch: 1,
          request_key: 'rk-peer-pa',
          source_message_id: paBMsg.id,
          action: 'create',
          draft: { source_type: 'webhook', display_name: 'Peer PA' },
          expires_at: Date.now() + 60_000,
        }),
      ).rejects.toThrow();

      // (d) Unverified spoofed agent message must be rejected
      await expect(async () =>
        app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.proposal.create', {
          request_id: 'r-spoof',
          agent_id: 'zen-a',
          node_epoch: 1,
          request_key: 'rk-spoof',
          source_message_id: spoofMsg.id,
          action: 'create',
          draft: { source_type: 'webhook', display_name: 'Spoof' },
          expires_at: Date.now() + 60_000,
        }),
      ).rejects.toThrow();

      // (e) Verified owner PA message in chat-pa-zen succeeds and delivers confirmation card strictly to owner-a & zen-a 1:1 DM
      const okReply = await app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.proposal.create', {
        request_id: 'r-pa-ok',
        agent_id: 'zen-a',
        node_epoch: 1,
        request_key: 'rk-pa-ok',
        source_message_id: paMsgInZenChat.id,
        action: 'create',
        draft: { source_type: 'webhook', display_name: 'GitHub Push' },
        expires_at: Date.now() + 60_000,
      });
      const dmCid = String(okReply.payload.conversation_id);
      expect(dmCid).not.toBe('chat-pa-zen');
      const dmParticipants = (db.prepare('SELECT user_id FROM conversation_participants WHERE conversation_id=?').all(dmCid) as { user_id: string }[])
        .map(r => r.user_id)
        .sort();
      expect(dmParticipants).toEqual(['owner-a', zenUser.id].sort());
      expect(okReply.payload.status).toBe('pending');

      // (f) F3 regression: non-PA Global Agent (zen-a) with task_graph tool enabled can cite verified PA message as task_graph source_message_id,
      // while PA itself (via executeDelegated, even when user resolves to human owner-a) cannot cite any PA-authored message as source_message_id.
      db.prepare("UPDATE agent_profiles SET tool_allowlist_json='[\"task_graph\"]', features_json='{\"task_graph\":true}' WHERE agent_id IN ('zen-a','pa-a')").run();
      const nonPaTask = app.im.gateway.tasks.execute(
        { kind: 'agent', id: 'zen-a', node_id: 'node-a', source_message_id: paMsgInZenChat.id },
        'create',
        { conversation_id: 'chat-pa-zen', request_key: 'rk-tg-zen', title: '晚间复盘任务', status: 'todo' },
        true,
        [],
      );
      expect(nonPaTask).toHaveProperty('graph_id');

      expect(() =>
        app.im.gateway.tasks.executeDelegated(
          { kind: 'agent', id: 'pa-a', node_id: 'node-a', source_message_id: paMsgInPrivateDm.id },
          'owner-a',
          'create',
          { conversation_id: 'dm-pa-a', request_key: 'rk-tg-pa-echo', title: '自回声任务', status: 'todo' },
          [],
        ),
      ).toThrow();
      expect(() =>
        app.im.gateway.tasks.executeDelegated(
          { kind: 'agent', id: 'pa-a', node_id: 'node-a', source_message_id: paBMsg.id },
          'owner-a',
          'create',
          { conversation_id: 'chat-pa-zen', request_key: 'rk-tg-pa-peer', title: '他人PA任务', status: 'todo' },
          [],
        ),
      ).toThrow();
    } finally {
      await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
