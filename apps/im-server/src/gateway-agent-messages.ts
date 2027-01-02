import { upsertAgentHealth } from './agent-health.js';
import { type AgentFailureCategory } from '@nano/product-contracts';
import { requireLifecycle } from './agent-lifecycle.js';
import { agentAvailable } from './identity.js';
import { randomUUID } from 'node:crypto';
import { chatId, one, now, fail, transaction, type Row } from './context.js';
import { decodeAgentPublication, type AgentPublication } from '@nano/product-contracts';
import type { Connection, Gateway } from './gateway.js';

type MessageGateway = Pick<Gateway, 'ctx' | 'requireAgent' | 'work' | 'publishAgentHealth'>;

/** Publish only health changes accepted by the current Agent health epoch. */
export function reportAgentHealth(gateway: MessageGateway, c: Connection, p: Row) {
  const db = gateway.ctx.db;
  const agent = gateway.requireAgent(c, String(p.agent_id));
  const state = p.state === 'degraded' ? 'degraded' : 'healthy';
  const result = upsertAgentHealth(db, {
    agent_id: String(agent.agent_id),
    state,
    failure_category: typeof p.failure_category === 'string' ? (p.failure_category as AgentFailureCategory) : null,
    failed_model: typeof p.failed_model === 'string' ? p.failed_model : null,
    turn_id: typeof p.turn_id === 'string' ? p.turn_id : null,
    detail: typeof p.detail === 'string' ? p.detail : null,
    occurred_at: typeof p.occurred_at === 'string' ? p.occurred_at : null,
  });
  if (result.changed) {
    gateway.publishAgentHealth(String(agent.agent_id), String(agent.node_id), result.record);
  }
  return { agent_id: String(agent.agent_id), state: result.record.state };
}

/** Retire all superseded scopes with the new main-session registration. */
export function ensureAgentSession(gateway: MessageGateway, c: Connection, p: Row) {
  const db = gateway.ctx.db;
  const agent = gateway.requireAgent(c, String(p.agent_id));
  if (agent.work_mode !== 'global' || typeof p.session_id !== 'string' || !p.session_id) fail(400, 'invalid_scope');
  // The profile commit may still be waiting for this very node's apply response.
  const runtime = (p.main_runtime ?? agent.main_runtime ?? 'dsh') as import('@nano/product-contracts').MainAgentRuntime;
  const predecessors = p.supersedes_session_ids;
  const registration = { scope: 'global_main' as const, title: agent.display_name, runtime };
  if (predecessors?.length) {
    // WorkSync may be behind by several runtime switches, even back to the same runtime.
    transaction(db, () => {
      db.prepare(
        `UPDATE agent_work_sessions
            SET payload=json_remove(json_set(payload,'$.retired',json('true'),'$.retired_reason','runtime_switch'),'$.historical_only')
            WHERE root_agent_id=? AND node_id=? AND scope='global_main' AND session_id IN (SELECT value FROM json_each(?))`,
      ).run(agent.agent_id, c.node_id, JSON.stringify(predecessors));
      gateway.work.register(agent.agent_id, p.session_id, c.node_id, {
        ...registration,
        supersedes_session_id: predecessors[0],
      });
    });
  } else gateway.work.register(agent.agent_id, p.session_id, c.node_id, registration);
  return { session_id: p.session_id };
}

/** Recover a prior dispatch only for its original source Agent. */
export function agentMessageStatus(gateway: MessageGateway, c: Connection, p: Row) {
  const db = gateway.ctx.db;
  const agent = gateway.requireAgent(c, String(p.agent_id));
  const previous = one(
    db,
    'SELECT * FROM agent_message_dispatch_log WHERE dispatch_request_key=? AND source_agent_id=?',
    `${agent.agent_id}:${String(p.operation_id)}`,
    agent.agent_id,
  );
  if (!previous) return { found: false };
  if (!one(db, 'SELECT 1 FROM conversations WHERE id=?', previous.conversation_id) || !agentAvailable(db, agent))
    fail(404, 'conversation_id not found');
  return {
    found: true,
    conversation_id: previous.conversation_id,
    message_id: previous.message_id,
    target_kind: previous.target_kind,
    target_id: previous.target_id,
    source_agent_id: agent.agent_id,
  };
}

/** Decode the publication from its originating session before dispatch. */
export function publishAgentMessage(gateway: MessageGateway, c: Connection, p: Row) {
  const s = gateway.ctx.messaging;
  const source = String(p.from_session_id ?? '')
    .replace(/^agent:/, '')
    .split('|tool_call:');
  const agent = gateway.requireAgent(c, source[0]!);
  if (p.reply_draft !== undefined) fail(422, 'reply_draft is retired; use ComposeMessage');
  let publication: AgentPublication;
  try {
    publication = decodeAgentPublication(p);
  } catch (error) {
    fail(400, (error as Error).message);
  }
  return s.publishAgent({ ...c, kind: 'gateway' }, agent.agent_id, source[1], publication);
}

/** Authorize system notices against the source Agent and conversation. */
export function publishSystemMessage(gateway: MessageGateway, c: Connection, p: Row) {
  const db = gateway.ctx.db;
  const s = gateway.ctx.messaging;
  const source =
    p.system_notice?.source_agent_id ??
    p.agent_id ??
    s
      .members(p.conversation_id)
      .find(
        (u) =>
          u.username.startsWith('agent:') &&
          one(db, 'SELECT 1 FROM agent_profiles WHERE agent_id=? AND node_id=?', u.username.slice(6), c.node_id),
      )
      ?.username.slice(6);
  const a = gateway.requireAgent(c, source);
  requireLifecycle(db, a.agent_id, p.lifecycle_revision);
  const isInboundMediaRejected = p.system_notice?.kind === 'inbound_media_rejected';
  const personal = one(db, 'SELECT * FROM personal_agent_bindings WHERE agent_id=?', a.agent_id);
  if (isInboundMediaRejected) {
    if (p.system_notice.source_agent_id !== a.agent_id) fail(403, 'system_notice_agent_mismatch');
    if (personal) {
      // Deterministic gateway pre-admission media notices contain no owner private data; allow mirroring into the PA's verified external shadow chat.
      s.incomingExternalSource({ ...c, kind: 'gateway' }, p.conversation_id, a.agent_id);
    } else {
      const chat = one(db, 'SELECT external_source,config_agent_id FROM conversations WHERE id=?', p.conversation_id);
      if (!chat?.external_source || chat.config_agent_id !== a.agent_id) fail(403, 'external_shadow_required');
      s.access({ ...c, kind: 'gateway' }, p.conversation_id, a.agent_id, 'write');
    }
  } else {
    if (personal && !gateway.ctx.personal!.ownerConversation(personal, p.conversation_id))
      fail(403, 'personal_reviewed_delivery_required');
    s.access({ ...c, kind: 'gateway' }, p.conversation_id, a.agent_id, 'write');
  }
  if (!p.text?.trim()) fail(400, 'text required');
  if (p.system_notice && !isInboundMediaRejected) {
    if (
      p.system_notice.kind !== 'self_evolution_review' ||
      !Array.isArray(p.system_notice.updated_targets) ||
      p.system_notice.updated_targets.some((x: string) => !['skills', 'memory'].includes(x))
    )
      fail(400, 'invalid system notice');
  }
  let system = one(db, "SELECT * FROM users WHERE username='system'");
  if (!system) {
    const uid = chatId('u_');
    db.prepare('INSERT INTO users(id,username,display_name,owner_id,created_at) VALUES(?,?,?,?,?)').run(
      uid,
      'system',
      'System',
      uid,
      now(),
    );
    system = one(db, 'SELECT * FROM users WHERE id=?', uid);
  }
  const m = s.insertMessage(
    p.conversation_id,
    system!.id,
    'system',
    p.text,
    [],
    p.idempotency_key ?? null,
    'completed',
    { system_notice: p.system_notice ? { ...p.system_notice, source_agent_display_name: a.display_name } : undefined },
  );
  return { message_id: m.id };
}

/** Return the persisted boundary identity, including on a retried report. */
export function recordConfigBoundary(gateway: MessageGateway, c: Connection, p: Row) {
  const db = gateway.ctx.db;
  const s = gateway.ctx.messaging;
  const a = gateway.requireAgent(c, p.agent_id);
  s.access({ ...c, kind: 'gateway' }, p.conversation_id, a.agent_id, 'write');
  const m = s.message(p.before_message_id);
  if (m.conversation_id !== p.conversation_id) fail(400, 'anchor not found');
  let b = one(
    db,
    'SELECT * FROM agent_config_boundaries WHERE conversation_id=? AND before_message_id=? AND runtime_fingerprint=?',
    p.conversation_id,
    p.before_message_id,
    p.runtime_fingerprint,
  );
  if (!b) {
    const id = randomUUID();
    const e = s.event(p.conversation_id, p.before_message_id, 'agent.config.changed', {
      id,
      agent_id: p.agent_id,
      before_message_id: p.before_message_id,
      applied_at: p.applied_at ?? now(),
    });
    db.prepare('INSERT INTO agent_config_boundaries VALUES(?,?,?,?,?,?,?,?,?)').run(
      id,
      p.conversation_id,
      p.agent_id,
      p.before_message_id,
      p.runtime_fingerprint,
      p.fingerprint_schema,
      p.profile_version ?? null,
      p.applied_at ?? now(),
      e.event_id,
    );
    b = { boundary_id: id };
  }
  return { request_id: p.request_id, boundary_id: b.boundary_id };
}
