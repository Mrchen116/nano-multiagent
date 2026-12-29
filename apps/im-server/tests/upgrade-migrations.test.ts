import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { agentConfigurationFingerprint } from '@nano/product-contracts';
import type { ImContext } from '../src/context.js';
import { openDatabase } from '../src/db.js';
import { candidateFingerprint, profileResponse } from '../src/control.js';
import { registerControlRoutes } from '../src/control-routes.js';
import { Gateway, type Connection } from '../src/gateway.js';
import { createIdentity } from '../src/identity.js';
import { connectFixtureGateway, fixture } from './control-fixture.js';

it('backfills agent_profiles.execution_mode when agent-worker-policy-v1 ran before execution_mode existed and allows agent creation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nano-exec-mode-migration-'));
  const dbPath = join(dir, 'im.db');
  let db = openDatabase(dbPath);
  try {
    db.prepare(
      "INSERT INTO users(id,username,display_name,owner_id,membership_status,is_company_admin,created_at) VALUES('u1','owner','Owner','o1','active',1,'2026-01-01')",
    ).run();
    db.prepare(
      "INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('n1','o1','Node 1','online')",
    ).run();
    db.prepare(
      "INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('n1','o1',1)",
    ).run();
    db.prepare(
      "INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,skills_selection_mode,created_at,updated_at) VALUES('legacy-agent','o1','n1','Legacy','global','explicit_denylist','2026-01-01','2026-01-01')",
    ).run();
    // Simulate a pre-f2aaa9cc1 DB: agent-worker-policy-v1 is already recorded, but execution_mode is absent.
    db.exec(`
      ALTER TABLE agent_profiles DROP COLUMN execution_mode;
      DELETE FROM schema_migrations WHERE version='agent-execution-mode-v1';
    `);
    expect(
      db.prepare("SELECT version FROM schema_migrations WHERE version='agent-worker-policy-v1'").get(),
    ).toEqual({ version: 'agent-worker-policy-v1' });
    expect(
      (db.prepare('PRAGMA table_info(agent_profiles)').all() as { name: string }[]).some(
        c => c.name === 'execution_mode',
      ),
    ).toBe(false);
    db.close();

    // Reopening must run agent-execution-mode-v1 and restore execution_mode with default 'super'.
    db = openDatabase(dbPath);
    expect(
      db.prepare("SELECT version FROM schema_migrations WHERE version='agent-execution-mode-v1'").get(),
    ).toEqual({ version: 'agent-execution-mode-v1' });
    expect(
      db.prepare("SELECT execution_mode FROM agent_profiles WHERE agent_id='legacy-agent'").get(),
    ).toEqual({ execution_mode: 'super' });

    // Agent creation via POST /im/v1/nodes/n1/agents must succeed (201) rather than 500.
    const identity = createIdentity(db, 'exec-mode-test-secret');
    identity.authenticateRequest = () => identity.user('u1')!;
    const ctx = {
      db,
      identity,
      publicUrl: 'http://im.test',
      gateway: {
        nodes: new Map(),
        browsers: new Set(),
        request: async (_node: string, action: string, payload: any) =>
          action === 'node.capabilities.resolve'
            ? { capabilities: { models: ['model'], tools: [], skills: [] } }
            : {
                status: 'applied',
                operation_id: payload.operation_id,
                candidate_fingerprint: payload.candidate_fingerprint,
                agent: payload.agent,
              },
        send: () => false,
        isOnline: () => true,
        authenticate: () => null,
      },
    } as unknown as ImContext;
    const gateway = new Gateway(ctx);
    ctx.gateway.nodes.set('n1', { node_id: 'n1', owner_id: 'o1', node_epoch: 1, socket: { readyState: 1 } } as Connection);
    ctx.gateway.valid = gateway.valid.bind(gateway);

    const app = Fastify();
    app.setErrorHandler((error: any, _req, reply) =>
      reply.code(error.statusCode ?? 500).send({ detail: error.message }),
    );
    registerControlRoutes(app, ctx);
    try {
      const created = await app.inject({
        method: 'POST',
        url: '/im/v1/nodes/n1/agents',
        payload: {
          agent_id: 'fresh-agent',
          display_name: 'Fresh',
          workspace_root: '/fresh',
          collaboration_scope: 'team',
          work_mode: 'global',
          skills: [],
          skills_selection_mode: 'explicit_denylist',
          features: { intelligent_ui: false, task_graph: false, proactive_planning: false, dreaming: false, plugin_management: false, cron_scheduling: false, heartbeat: false },
          tool_allowlist: [],
        },
      });
      expect(created.statusCode).toBe(201);
      expect(created.json().execution_mode).toBe('native');
    } finally {
      await app.close();
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('normalizes legacy pre-feat-908 schedule tools stored in agent_profiles before node convergence', async () => {
  const { ctx, db } = fixture();
  connectFixtureGateway({ ctx, db });
  const legacyTools = ['task_graph', 'schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete', 'schedule_run', 'schedule_history'];
  const normalizedTools = ['task_graph', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'];
  db.prepare('UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id=?').run(JSON.stringify(legacyTools), 'a');

  const row = db.prepare('SELECT * FROM agent_profiles WHERE agent_id=?').get('a') as any;
  const view = profileResponse(row);
  expect(view.tool_allowlist).toEqual(normalizedTools);
  expect(candidateFingerprint({ agent_id: 'a', tool_allowlist: legacyTools })).toBe(
    agentConfigurationFingerprint({ agent_id: 'a', tool_allowlist: normalizedTools }),
  );

  // Editing an unrelated field (display_name) on the legacy profile must succeed without 422.
  const app = Fastify();
  app.setErrorHandler((error: any, _req, reply) =>
    reply.code(error.statusCode ?? 500).send({ detail: error.message }),
  );
  registerControlRoutes(app, ctx);
  ctx.gateway.request = async (_node, action, payload) =>
    action === 'node.capabilities.resolve'
      ? { capabilities: { models: ['model'] } }
      : {
          status: 'applied',
          operation_id: (payload as { operation_id: string }).operation_id,
          candidate_fingerprint: (payload as { candidate_fingerprint: string }).candidate_fingerprint,
          agent: (payload as { agent: unknown }).agent,
        };
  try {
    const res = await app.inject({
      method: 'PATCH',
      url: '/im/v1/agents/a/config',
      payload: { display_name: 'Renamed', collaboration_scope: 'team', profile_version: 1 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().tool_allowlist).toEqual(normalizedTools);
  } finally {
    await app.close();
  }
});

it('keeps schema.sql synchronized with migrated user and message columns on fresh databases', () => {
  const db = openDatabase(':memory:');
  try {
    const userCols = new Set((db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map(c => c.name));
    const msgCols = new Set((db.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).map(c => c.name));
    const profileCols = new Set((db.prepare('PRAGMA table_info(agent_profiles)').all() as { name: string }[]).map(c => c.name));
    expect(userCols.has('email')).toBe(true);
    expect(userCols.has('email_verified_at')).toBe(true);
    expect(msgCols.has('caller_payload_json')).toBe(true);
    expect(profileCols.has('execution_mode')).toBe(true);
  } finally {
    db.close();
  }
});

it('upgrades the message event index without losing creation, latest activity or replay data', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nano-event-index-'));
  const path = join(dir, 'im.db');
  let db = openDatabase(path);
  try {
    db.exec(`
      DROP INDEX IF EXISTS conversation_events_created;
      CREATE INDEX IF NOT EXISTS conversation_events_message ON conversation_events(message_id,event_type);
      INSERT INTO conversations(id,title,created_at) VALUES('chat','chat','2026-01-01');
      INSERT INTO conversation_events(conversation_id,event_type,delivery_status,payload_json,created_at)
        VALUES('chat','message.created','running','{}','2026-01-01'),('chat','message.delta','running','{}','2026-01-02');
    `);
    for (let i=0; i<2; i++) {
      db.close();
      db = openDatabase(path);
      const indexes = db.prepare("PRAGMA index_list('conversation_events')").all().map(index=>index.name);
      expect(indexes).not.toContain('conversation_events_message');
      expect(indexes).toEqual(expect.arrayContaining(['conversation_events_created','conversation_events_latest','conversation_events_by_chat']));
      expect(db.prepare("SELECT event_type FROM conversation_events ORDER BY event_id").all().map(r=>r.event_type))
        .toEqual(['message.created','message.delta']);
      expect(db.prepare("PRAGMA synchronous").get()?.synchronous).toBe(2);
    }
  } finally {
    db.close();
    rmSync(dir, {recursive:true,force:true});
  }
});
