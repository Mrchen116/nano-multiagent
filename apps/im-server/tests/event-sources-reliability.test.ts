import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createServer } from '../src/server.js';
import type { Connection } from '../src/gateway.js';

function testPublicKeyBase64(): string {
  const { publicKey } = generateKeyPairSync('x25519');
  const jwk = publicKey.export({ format: 'jwk' });
  return Buffer.from(jwk.x!, 'base64url').toString('base64');
}

async function setupFixture(pollCapable = true) {
  const dir = await mkdtemp(join(tmpdir(), 'nano-im-rel-'));
  const app = await createServer({
    dbPath: join(dir, 'im.sqlite3'),
    uploadDir: join(dir, 'uploads'),
    publicUrl: 'http://127.0.0.1:8012',
    jwtSecret: 'isolated-reliability-test-secret',
  });
  const { db } = app.im;
  const now = new Date().toISOString();

  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status,personal_space_enabled) VALUES('owner-a','owner-a','Alice','owner-a',?,'active',1)").run(now);
  db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('node-a','owner-a','Alice Mac','online')").run();
  db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node-a','owner-a',1)").run();
  db.prepare("INSERT INTO node_credential_keys(node_id,owner_id,key_id,algorithm,public_key,updated_at) VALUES('node-a','owner-a','key-1','X25519-HKDF-SHA256-AES-256-GCM',?,?)").run(testPublicKeyBase64(), now);
  db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,work_mode,collaboration_scope,space_id,created_at,updated_at) VALUES('pa-a','owner-a','node-a','Alice PA','/pa','global','owner_only','company:default',?,?)").run(now, now);

  const paUser = app.im.messaging.agentUser('pa-a');
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,space_id,config_agent_id,created_at) VALUES('dm-pa-a','Alice PA','direct','owner-a','company:default','pa-a',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm-pa-a','owner-a')").run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm-pa-a',?)").run(paUser.id);
  db.prepare("INSERT INTO personal_agent_bindings VALUES('bind-a','owner-a','owner-a','pa-a','node-a',1,'dm-pa-a','Alice PA','create','active',NULL,?)").run(now);
  db.prepare("INSERT INTO pa_policies(binding_id) VALUES('bind-a')").run();

  const sentFrames: { type: string; payload: Record<string, any> }[] = [];
  const nodeConn = {
    node_id: 'node-a',
    owner_id: 'owner-a',
    node_epoch: 1,
    socket: { readyState: 1, send(raw: string) { sentFrames.push(JSON.parse(raw)); }, close() {} },
    lastSeen: Date.now(),
    agent_lifecycle_v1: true,
    agent_deletion_v1: true,
    event_source_poll_v1: pollCapable,
  } as unknown as Connection;
  app.im.gateway.nodes.set('node-a', nodeConn);
  app.im.identity.authenticateRequest = req => {
    const id = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();
    const user = app.im.identity.user(id);
    if (!user) throw Object.assign(new Error('Unauthorized'), { statusCode: 401 });
    return user;
  };
  return { dir, app, sentFrames, nodeConn };
}

describe('IM Server Event Sources Reliability (feat-1248)', () => {
  it('enforces event_source_poll_v1 capability gate on legacy nodes and monotonic observed_seq', async () => {
    const { dir, app, nodeConn } = await setupFixture(false);
    try {
      // Legacy node without event_source_poll_v1 rejects poll/artifact create with 409 unsupported_poll_artifact.
      const blocked = await app.inject({
        method: 'POST',
        url: '/im/v1/agents/pa-a/event-sources',
        headers: { authorization: 'Bearer owner-a' },
        payload: {
          source_type: 'local_plugin',
          display_name: 'Managed Poll',
          config: {
            runtime: 'node',
            entry_filename: 'poll.mjs',
            artifact_ref: 'staging:s1',
            artifact_digest: 'a'.repeat(64),
            poll_interval_seconds: 60,
          },
        },
      });
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().detail?.code).toBe('unsupported_poll_artifact');

      // Upgrade node capability and create succeeds.
      nodeConn.event_source_poll_v1 = true;
      const created = await app.inject({
        method: 'POST',
        url: '/im/v1/agents/pa-a/event-sources',
        headers: { authorization: 'Bearer owner-a' },
        payload: {
          source_type: 'local_plugin',
          display_name: 'Managed Poll',
          config: {
            runtime: 'node',
            entry_filename: 'poll.mjs',
            artifact_ref: 'staging:s1',
            artifact_digest: 'a'.repeat(64),
            poll_interval_seconds: 60,
          },
        },
      });
      expect(created.statusCode).toBe(201);
      const sourceId = created.json().source.source_id as string;

      // Newer error frame (observed_seq=10) then delayed older green frame (observed_seq=9) -> stale green rejected.
      await app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.status', {
        source_id: sourceId,
        agent_id: 'pa-a',
        observed_revision: 1,
        runtime_incarnation: 'inc-2',
        status_sequence: 1,
        observed_seq: 10,
        runtime_state: 'error',
        health_phase: 'paused_error',
        error_code: 'script_crash',
        error_message: 'boom',
        incident_id: 'inc-fault-1',
      });
      await app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.status', {
        source_id: sourceId,
        agent_id: 'pa-a',
        observed_revision: 1,
        runtime_incarnation: 'inc-1',
        status_sequence: 99,
        observed_seq: 9,
        runtime_state: 'running',
        health_phase: 'healthy',
        error_code: null,
        error_message: null,
      });
      const list = await app.inject({
        method: 'GET',
        url: '/im/v1/agents/pa-a/event-sources',
        headers: { authorization: 'Bearer owner-a' },
      });
      expect(list.json().sources[0].observed.health_phase).toBe('paused_error');
      expect(list.json().sources[0].observed.observed_seq).toBe(10);
    } finally {
      await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('enforces CAS confirm vs cancel, fault_repair invariants, and muted service card upsert without Agent relay', async () => {
    const { dir, app, sentFrames, nodeConn } = await setupFixture(true);
    try {
      // Create an active managed poll source and mark an active fault incident on it.
      const created = await app.inject({
        method: 'POST',
        url: '/im/v1/agents/pa-a/event-sources',
        headers: { authorization: 'Bearer owner-a' },
        payload: {
          source_type: 'local_plugin',
          display_name: 'Watcher',
          config: {
            runtime: 'node',
            entry_filename: 'poll.mjs',
            artifact_ref: 'stage:v1',
            artifact_digest: '1'.repeat(64),
            poll_interval_seconds: 60,
          },
        },
      });
      const sourceId = created.json().source.source_id as string;
      await app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.status', {
        source_id: sourceId,
        agent_id: 'pa-a',
        observed_revision: 1,
        runtime_incarnation: 'inc-1',
        status_sequence: 1,
        observed_seq: 5,
        runtime_state: 'error',
        health_phase: 'paused_error',
        error_code: 'parse_error',
        error_message: 'unexpected json',
        incident_id: 'inc-42',
      });

      const expiresAt = Date.now() + 3600_000;
      // Widening (changing source_type) on fault_repair is rejected.
      await expect(async () =>
        app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.proposal.create', {
          agent_id: 'pa-a',
          action: 'update',
          origin: 'fault_repair',
          node_epoch: 1,
          fault_incident_id: 'inc-42',
          target_source_id: sourceId,
          request_key: 'bad-widen',
          expires_at: expiresAt,
          diagnosis_summary: 'bad',
          change_summary: 'widen',
          draft: { source_type: 'webhook', display_name: 'Watcher', webhook: { default_delivery: 'immediate_wake' } },
        }),
      ).rejects.toThrow(/source_type_immutable/);

      // Valid fault_repair card succeeds without source_message_id.
      const repairReply = await app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.proposal.create', {
        agent_id: 'pa-a',
        action: 'update',
        origin: 'fault_repair',
        node_epoch: 1,
        fault_incident_id: 'inc-42',
        target_source_id: sourceId,
        request_key: 'repair-inc-42',
        expires_at: expiresAt,
        diagnosis_summary: '上游字段改名为 results',
        change_summary: '兼容 results 与 items',
        diff_preview: '- d.items\n+ d.results ?? d.items',
        artifact_digest: '2'.repeat(64),
        draft: {
          source_type: 'local_plugin',
          display_name: 'Watcher',
          local_plugin: {
            runtime: 'node',
            entry_filename: 'poll.mjs',
            artifact_ref: 'stage:v2',
            artifact_digest: '2'.repeat(64),
            poll_interval_seconds: 60,
          },
        },
      });
      const proposalId = (repairReply?.payload as { proposal_id: string }).proposal_id;
      const proposalMsgId = (repairReply?.payload as { message_id: string }).message_id;
      const hydratedProposal = app.im.messaging.message(proposalMsgId);
      expect(hydratedProposal.event_source_proposals?.[0]?.origin).toBe('fault_repair');

      // Second distinct repair card for same fault_incident_id is rejected (max 1/incident).
      await expect(async () =>
        app.im.gateway.eventSourceHandler!(nodeConn, 'event_source.proposal.create', {
          agent_id: 'pa-a',
          action: 'update',
          origin: 'fault_repair',
          node_epoch: 1,
          fault_incident_id: 'inc-42',
          target_source_id: sourceId,
          request_key: 'repair-inc-42-second',
          expires_at: expiresAt,
          diagnosis_summary: 'dup',
          change_summary: 'dup',
          artifact_digest: '3'.repeat(64),
          draft: {
            source_type: 'local_plugin',
            display_name: 'Watcher',
            local_plugin: {
              runtime: 'node',
              entry_filename: 'poll.mjs',
              artifact_ref: 'stage:v3',
              artifact_digest: '3'.repeat(64),
              poll_interval_seconds: 60,
            },
          },
        }),
      ).rejects.toThrow(/fault_repair_limit_exceeded/i);

      // Concurrent confirm vs cancel: exactly one transitions, the other sees already resolved.
      const [c1, c2] = await Promise.all([
        app.inject({ method: 'POST', url: `/im/v1/event-source-proposals/${proposalId}/confirm`, headers: { authorization: 'Bearer owner-a' }, payload: {} }),
        app.inject({ method: 'POST', url: `/im/v1/event-source-proposals/${proposalId}/cancel`, headers: { authorization: 'Bearer owner-a' }, payload: {} }),
      ]);
      const statuses = [c1.statusCode, c2.statusCode].sort();
      expect(statuses).toEqual([200, 409]);

      // Muted fallback service card upsert through full Gateway.handle() dispatch: never relays to Agent Inbox, updates in place on recovery.
      const beforeRelayCount = sentFrames.filter(f => f.type === 'relay.message').length;
      const up1 = await app.im.gateway.handle(nodeConn, 'event_source.service_card.upsert', {
        request_id: 'req-sc-1',
        node_id: 'node-a',
        card_key: 'agent:pa-a:source:es:inc-42',
        agent_id: 'pa-a',
        source_id: sourceId,
        incident_id: 'inc-42',
        display_name: 'Watcher',
        source_type: 'local_plugin',
        health_phase: 'paused_error',
        reason_code: 'llm_unavailable',
        settings_path: '/settings/agents/pa-a?view=events',
      });
      const up2 = await app.im.gateway.handle(nodeConn, 'event_source.service_card.upsert', {
        request_id: 'req-sc-2',
        node_id: 'node-a',
        card_key: 'agent:pa-a:source:es:inc-42',
        agent_id: 'pa-a',
        source_id: sourceId,
        incident_id: 'inc-42',
        display_name: 'Watcher',
        source_type: 'local_plugin',
        health_phase: 'healthy',
        reason_code: 'recovered',
        settings_path: '/settings/agents/pa-a?view=events',
      });
      const cardMsg1 = (up1?.payload as { message_id: string }).message_id;
      const cardMsg2 = (up2?.payload as { message_id: string }).message_id;
      expect(cardMsg1).toBe(cardMsg2);
      const hydratedCard = app.im.messaging.message(cardMsg2);
      expect(hydratedCard.event_source_service_card?.health_phase).toBe('healthy');
      expect(sentFrames.filter(f => f.type === 'relay.message')).toHaveLength(beforeRelayCount);
    } finally {
      await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
