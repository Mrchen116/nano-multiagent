import {captureContactChanges} from './contact-changes.js';
import { settingsHttp } from '@nano/product-contracts/im-settings-http';
import { jsonRouteOptions } from './json-response.js';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AgentDeletionIntent, AgentDeletionView, AgentWorkspaceWitness } from '@nano/product-contracts';
import { all, body, fail, one, params, transaction, type ImContext, type Row } from './context.js';
import { AgentLifecycles, lifecycle } from './agent-lifecycle.js';
import { canAccessSpace } from './identity.js';
import { conversationAccess } from './conversation-access.js';

export function deletionIntent(row: Row): AgentDeletionIntent {
  return {agent_id:row.agent_id, operation_id:row.operation_id, revision:row.revision,
    ...(row.workspace_json ? {workspace:JSON.parse(row.workspace_json) as AgentWorkspaceWitness} : {})};
}

/** Return the saved operation on reconnect without exposing it to another owner. */
export function resumableAgentDeletions(
  ctx: ImContext,
  node: string,
  owner: string,
  epoch: number,
  options?: { allowPersonal?: boolean },
): AgentDeletionIntent[] {
  const allowPersonal = options?.allowPersonal === true;
  const rows = all(
    ctx.db,
    "SELECT d.*, CASE WHEN EXISTS(SELECT 1 FROM personal_agent_bindings b WHERE b.agent_id=d.agent_id) THEN 1 ELSE 0 END AS is_personal FROM agent_deletions d WHERE d.node_id=? AND d.owner_id=? AND d.node_epoch=? AND d.state IN ('waiting_node','deleting')",
    node,
    owner,
    epoch,
  );
  return rows.filter((row) => allowPersonal || !row.is_personal).map(deletionIntent);
}

/** Advance a stopping deletion to waiting_node and dispatch `agent.deletion.apply` once stop is confirmed. */
export function advanceStoppingDeletion(ctx: ImContext, agentId: string, revision: number): void {
  const updated = transaction(ctx.db, () => {
    const op = one(
      ctx.db,
      "SELECT * FROM agent_deletions WHERE agent_id=? AND revision=? AND state='stopping'",
      agentId,
      revision,
    );
    if (!op) return null;
    ctx.db
      .prepare("UPDATE agent_deletions SET state='waiting_node',error_detail=NULL WHERE operation_id=?")
      .run(op.operation_id);
    return one(ctx.db, 'SELECT * FROM agent_deletions WHERE operation_id=?', op.operation_id);
  });
  if (!updated) return;
  const isPersonal = Boolean(one(ctx.db, 'SELECT 1 FROM personal_agent_bindings WHERE agent_id=?', agentId));
  const connection = ctx.gateway.nodes.get(updated.node_id);
  const conn = connection?.socket.readyState === 1 && ctx.gateway.valid(connection) ? connection : undefined;
  if (!conn || !conn.agent_deletion_v1 || (isPersonal && !conn.pa_deletion_v1)) return;
  ctx.gateway.send(updated.node_id, { type: 'agent.deletion.apply', payload: deletionIntent(updated) });
}

/** Mark an in-flight stopping deletion as failed when the node reports `stop_unconfirmed`. */
export function failStoppingDeletion(ctx: ImContext, agentId: string, revision: number, detail: string): void {
  ctx.db
    .prepare("UPDATE agent_deletions SET state='failed',error_detail=? WHERE agent_id=? AND revision=? AND state='stopping'")
    .run(detail.slice(0, 500), agentId, revision);
}

export function requireDeletionOperation(ctx: ImContext, identity: {node_id:string;owner_id:string;node_epoch:number}, input: Row): Row {
  if (typeof input.agent_id!=='string' || typeof input.operation_id!=='string') fail(422,'invalid_agent_deletion');
  const operation = one(ctx.db, 'SELECT * FROM agent_deletions WHERE agent_id=? AND operation_id=? AND node_id=? AND owner_id=? AND node_epoch=?',
    input.agent_id, input.operation_id, identity.node_id, identity.owner_id, identity.node_epoch);
  if (!operation) fail(404, 'agent_deletion_not_found');
  return operation;
}

export function executionCleanupRevision(ctx: ImContext, conversationId: string): number {
  return one(ctx.db, 'SELECT revision FROM conversation_execution_cleanup WHERE conversation_id=?', conversationId)?.revision ?? 0;
}

/** Resolve former Work anchors using their original space and current chat permissions. */
export function rejectDeletedExecution(ctx: ImContext, user: Row, agentId: string, kind: 'session'|'message'|'agent', targetId: string): void {
  const row = one(ctx.db, "SELECT p.space_id FROM agent_deletions d JOIN agent_profiles p USING(agent_id) WHERE d.agent_id=? AND d.state='deleted'", agentId);
  if (!row) return;
  if (!canAccessSpace(user, row.space_id)) fail(404, 'agent_not_accessible');
  const link = kind === 'agent' ? row : one(ctx.db, 'SELECT * FROM deleted_agent_work_links WHERE agent_id=? AND kind=? AND target_id=?', agentId, kind, targetId);
  if (!link || link.conversation_id && !conversationAccess(ctx.db, link.conversation_id, user.id)) fail(404, 'agent_not_accessible');
  fail(410, 'agent_execution_deleted');
}

const executionFields = ['tool_calls','thinking','background_returns','reply_process','token_usage','permission_requests','awaiting_permission_at','elapsed_ms','kernel_message_id'];
const executionEvents = ['tool_call.upserted','tool_call.completed','thinking.segment','reply_process.upserted','reply_process.updated','background_return.updated','run.heartbeat','permission.request','permission.submitted','permission.resolved'];

function purgeCenterExecution(ctx: ImContext, id: string): string[] {
  const db = ctx.db, sender=`agent:${id}`;
  const targetMessages="SELECT m.id FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE u.username=?";
  const affected=all(db,`SELECT conversation_id FROM messages WHERE id IN (${targetMessages})
    UNION SELECT cp.conversation_id FROM conversation_participants cp JOIN users u ON u.id=cp.user_id WHERE u.username=?`,
    sender,sender).map(row=>String(row.conversation_id));
  db.prepare(`INSERT OR IGNORE INTO deleted_agent_work_links
    SELECT ?,'message',id,conversation_id FROM messages WHERE id IN (${targetMessages})`).run(id,sender);
  db.prepare(`UPDATE messages SET tool_calls_json=NULL,thinking_json=NULL,background_returns_json=NULL,reply_process_json=NULL,
    token_usage_json=NULL,permission_request_json=NULL,awaiting_permission_at=NULL,elapsed_ms=NULL,kernel_message_id=NULL
    WHERE id IN (${targetMessages})`).run(sender);
  db.prepare(`DELETE FROM conversation_events WHERE message_id IN (${targetMessages})
    AND event_type IN (SELECT value FROM json_each(?))`).run(sender,JSON.stringify(executionEvents));
  const paths=executionFields.flatMap(key=>[`$.${key}`,`$.message.${key}`]);
  db.prepare(`UPDATE conversation_events SET payload_json=json_remove(payload_json,${paths.map(()=>'?').join(',')})
    WHERE message_id IN (${targetMessages})`).run(...paths,sender);
  const revision=db.prepare(`INSERT INTO conversation_execution_cleanup VALUES(?,1)
    ON CONFLICT(conversation_id) DO UPDATE SET revision=revision+1`);
  for (const conversation of affected) revision.run(conversation);
  db.prepare(`INSERT OR IGNORE INTO deleted_agent_work_links
    SELECT root_agent_id,'session',session_id,NULL FROM agent_work_sessions WHERE root_agent_id=?`).run(id);
  for (const table of ['agent_work_items','agent_work_turns']) db.prepare(
    `DELETE FROM ${table} WHERE session_id IN (SELECT session_id FROM agent_work_sessions WHERE root_agent_id=?)`).run(id);
  db.prepare('DELETE FROM agent_work_lifetime_usage WHERE root_agent_id=?').run(id);
  db.prepare('DELETE FROM agent_work_stops WHERE agent_id=?').run(id);
  db.prepare('DELETE FROM agent_work_sessions WHERE root_agent_id=?').run(id);
  db.prepare('DELETE FROM agent_work_events WHERE root_agent_id=?').run(id);
  db.prepare('DELETE FROM agent_work_revisions WHERE root_agent_id=?').run(id);
  db.prepare('DELETE FROM agent_work_journal_offsets WHERE root_agent_id=?').run(id);
  db.prepare("DELETE FROM agent_work_query_snapshots WHERE json_extract(data,'$.agent')=?").run(id);
  db.prepare('DELETE FROM agent_config_operations WHERE agent_id=?').run(id);
  db.prepare('DELETE FROM agent_settings_snapshots WHERE agent_id=?').run(id);
  db.prepare("UPDATE pa_agent_creations SET configuration_json='{}' WHERE agent_id=?").run(id);
  db.prepare("DELETE FROM relay_tasks WHERE json_extract(payload_json,'$.agent_id')=?").run(id);
  db.prepare('DELETE FROM task_context_index WHERE agent_id=?').run(id);
  db.prepare('DELETE FROM agent_message_dispatch_log WHERE source_agent_id=?').run(id);
  db.prepare(`UPDATE channel_manifest_heads SET manifest_revision=manifest_revision+1
    WHERE node_id IN (SELECT node_id FROM agent_channels WHERE agent_id=?)`).run(id);
  db.prepare(`DELETE FROM agent_channel_status WHERE channel_id IN (
    SELECT channel_id FROM agent_channels WHERE agent_id=? UNION SELECT channel_id FROM agent_channel_removals WHERE agent_id=?)`).run(id,id);
  db.prepare('DELETE FROM agent_channels WHERE agent_id=?').run(id);
  // Keep the normal removal acknowledgement until a later manifest can cover it.
  db.prepare(`UPDATE agent_channel_removals SET display_config_json='{}',apply_state='applied',apply_error_code=NULL,
    apply_error_message=NULL,applied_at=COALESCE(applied_at,datetime('now')) WHERE agent_id=?`).run(id);
  db.prepare(`UPDATE event_source_manifest_heads SET manifest_revision=manifest_revision+1
    WHERE node_id IN (SELECT node_id FROM agent_event_sources WHERE agent_id=?)`).run(id);
  db.prepare(`DELETE FROM agent_event_source_status WHERE source_id IN (
    SELECT source_id FROM agent_event_sources WHERE agent_id=? UNION SELECT source_id FROM agent_event_source_removals WHERE agent_id=?)`).run(id,id);
  db.prepare('DELETE FROM agent_event_deliveries WHERE agent_id=?').run(id);
  db.prepare('DELETE FROM agent_signatures WHERE agent_id=?').run(id);
  db.prepare('DELETE FROM agent_event_recent WHERE agent_id=?').run(id);
  db.prepare('DELETE FROM oauth_pending_states WHERE agent_id=?').run(id);
  db.prepare("UPDATE event_source_proposals SET status='expired',resolved_at=COALESCE(resolved_at,datetime('now')) WHERE agent_id=? AND status='pending'").run(id);
  db.prepare('DELETE FROM event_source_service_cards WHERE agent_id=?').run(id);
  db.prepare("UPDATE credential_requests SET status='expired',resolved_at=COALESCE(resolved_at,datetime('now')) WHERE agent_id=? AND status='pending'").run(id);
  db.prepare('DELETE FROM credential_requests WHERE agent_id=?').run(id);
  db.prepare('DELETE FROM credential_clear_operations WHERE agent_id=?').run(id);
  db.prepare('DELETE FROM credential_slot_sequences WHERE agent_id=?').run(id);
  db.prepare('DELETE FROM agent_credential_wakeups WHERE agent_id=?').run(id);
  db.prepare('DELETE FROM agent_event_sources WHERE agent_id=?').run(id);
  db.prepare(`UPDATE agent_event_source_removals SET apply_state='applied',apply_error_code=NULL,
    apply_error_message=NULL,applied_at=COALESCE(applied_at,datetime('now')) WHERE agent_id=?`).run(id);
  const personalBinding = one(db, 'SELECT * FROM personal_agent_bindings WHERE agent_id=?', id);
  if (personalBinding) {
    // Keep the former PA direct conversation and its messages/attachments as ordinary read-only history,
    // while clearing any pin and releasing the owner binding so a brand-new PA can be created immediately.
    db.prepare('UPDATE conversation_participants SET is_pinned=0 WHERE conversation_id=?').run(personalBinding.conversation_id);
    db.prepare(
      `DELETE FROM pa_reply_drafts WHERE message_id IN (
        SELECT m.id FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE u.username=?
        UNION SELECT id FROM messages WHERE conversation_id=?
      )`,
    ).run(sender, personalBinding.conversation_id);
    db.prepare('DELETE FROM pa_runtime_status WHERE binding_id=?').run(personalBinding.binding_id);
    db.prepare('DELETE FROM pa_source_events WHERE binding_id=?').run(personalBinding.binding_id);
    db.prepare('DELETE FROM pa_source_reads WHERE binding_id=?').run(personalBinding.binding_id);
    db.prepare('DELETE FROM pa_contact_blocks WHERE binding_id=?').run(personalBinding.binding_id);
    db.prepare('DELETE FROM pa_contact_violations WHERE binding_id=?').run(personalBinding.binding_id);
    db.prepare('DELETE FROM pa_incident_evidence WHERE binding_id=?').run(personalBinding.binding_id);
    db.prepare('DELETE FROM pa_incidents WHERE binding_id=?').run(personalBinding.binding_id);
    db.prepare('DELETE FROM pa_agent_creations WHERE binding_id=?').run(personalBinding.binding_id);
    db.prepare('DELETE FROM pa_policies WHERE binding_id=?').run(personalBinding.binding_id);
    db.prepare('DELETE FROM pa_binding_scopes WHERE binding_id=?').run(personalBinding.binding_id);
    db.prepare(
      `DELETE FROM pa_operations WHERE binding_id=? AND operation_id NOT IN (
        SELECT representation_operation_id FROM pa_delegated_messages WHERE representation_operation_id IS NOT NULL
      )`,
    ).run(personalBinding.binding_id);
    db.prepare("UPDATE pa_operations SET state='invalidated',verdict_ref=NULL WHERE binding_id=? AND state IN ('prepared','allowed')").run(
      personalBinding.binding_id,
    );
    db.prepare('DELETE FROM personal_agent_bindings WHERE binding_id=?').run(personalBinding.binding_id);
    db.prepare(
      'DELETE FROM pa_node_residencies WHERE node_id=? AND owner_id=? AND NOT EXISTS (SELECT 1 FROM personal_agent_bindings WHERE node_id=? AND owner_id=?)',
    ).run(personalBinding.node_id, personalBinding.owner_id, personalBinding.node_id, personalBinding.owner_id);
  }
  db.prepare(`UPDATE agent_profiles SET is_stale=1,staled_at=datetime('now'),description='',workspace_root=NULL,
    workspace_is_default=NULL,default_model=NULL,model_fallbacks_json='[]',reasoning_effort=NULL,approval_mode=NULL,
    features_json='{}',skills_json='[]',skills_selection_mode='explicit_denylist',tool_allowlist_json='[]',heartbeat_json=NULL
    WHERE agent_id=?`).run(id);
  return affected;
}

export function reportAgentDeletion(ctx: ImContext, operation: Row, input: Row): void {
  if (!['deleting','failed','deleted'].includes(input.state)) fail(422, 'invalid_agent_deletion_state');
  if (operation.state === 'deleted') return;
  if (operation.state === 'failed' && input.state !== 'deleted') return;
  const publishContacts = input.state === 'deleted' ? captureContactChanges(ctx, {agentIds:[operation.agent_id]}) : undefined;
  const frames = transaction(ctx.db, () => {
    const conversations = input.state === 'deleted' ? purgeCenterExecution(ctx, operation.agent_id) : [];
    ctx.db.prepare('UPDATE agent_deletions SET state=?,error_detail=? WHERE operation_id=?')
      .run(input.state,typeof input.error_detail === 'string' && input.state === 'failed' ? input.error_detail.slice(0,500) : null,operation.operation_id);
    if (input.state==='deleted' && operation.workspace_json)
      ctx.db.prepare("UPDATE agent_deletions SET workspace_json=json_remove(workspace_json,'$.path') WHERE operation_id=?").run(operation.operation_id);
    // A cleanup between the client's sync snapshot and WebSocket resume must be replayable.
    return conversations.map(id=>ctx.messaging.event(id,null,'conversation.execution_cleanup',
      {conversation_id:id,execution_cleanup_revision:executionCleanupRevision(ctx,id)},'completed',false));
  });
  publishContacts?.();
  if (input.state === 'deleted') ctx.usageFacts?.snapshot(operation.agent_id);
  for (const frame of frames) {
    ctx.messaging.publishCommitted(frame);
  }
}

export function registerAgentDeletionRoutes(app: FastifyInstance, ctx: ImContext): void {
  const db = ctx.db;
  const lifecycles = new AgentLifecycles(ctx);
  const authorized = (req: FastifyRequest) => {
    const user = ctx.identity.authenticateRequest(req);
    const profile = one(db,'SELECT * FROM agent_profiles WHERE agent_id=?',params(req).agent_id);
    if (!profile || !canAccessSpace(user,profile.space_id)) fail(404,'agent_not_found');
    if (user.owner_id!==profile.owner_id || user.username.startsWith('agent:')) fail(403,'agent_owner_required');
    return { user, profile };
  };
  const operation = (profile: Row) => one(db,'SELECT * FROM agent_deletions WHERE agent_id=?',profile.agent_id);
  const isConfirmedStopped = (state: ReturnType<typeof lifecycle>, revision = state.revision) =>
    state.desired === 'disabled' && state.observed === 'disabled' && state.applied_revision === revision;
  const eligibility = (profile: Row) => {
    const state = lifecycle(db,profile.agent_id);
    const binding = one(db,'SELECT * FROM personal_agent_bindings WHERE agent_id=?',profile.agent_id);
    const connection = ctx.gateway.nodes.get(profile.node_id);
    const conn = connection?.socket.readyState===1 && ctx.gateway.valid(connection) ? connection : undefined;
    const stopped = isConfirmedStopped(state);
    const reason = profile.is_stale || (binding && binding.status !== 'active')
      ? 'agent_deletion_unavailable'
      : !conn
        ? 'node_offline'
        : !conn.agent_deletion_v1 || (binding && !conn.pa_deletion_v1) || (!stopped && !conn.agent_lifecycle_v1)
          ? 'node_upgrade_required'
          : undefined;
    return { state, conn, binding, stopped, reason };
  };
  const view = (profile: Row, saved = operation(profile)): AgentDeletionView => {
    const {state,reason,conn,stopped} = eligibility(profile);
    const operationState = (saved?.state==='deleting' || saved?.state==='stopping') && !conn ? 'waiting_node' : saved?.state;
    const failureStage = saved?.state === 'failed'
      ? (isConfirmedStopped(state, saved.revision) ? 'cleanup' as const : 'stop' as const)
      : undefined;
    return {
      agent_id:profile.agent_id,
      eligible:!reason && !saved,
      ...(!reason && !saved ? { requires_stop: !stopped } : {}),
      revision:state.revision,
      profile_version:profile.profile_version,
      ...(reason && !saved ? {reason} : {}),
      ...(saved ? {operation:{operation_id:saved.operation_id,state:operationState,
        ...(failureStage ? {failure_stage:failureStage} : {}),
        delete_workspace:!!saved.workspace_json,
        ...(saved.error_detail ? {error_detail:saved.error_detail} : {})}} : {}),
    };
  };
  app.route({...jsonRouteOptions(settingsHttp.deletion), handler: async (req,reply) => {
    reply.header('Cache-Control','private, no-store');
    const { profile } = authorized(req);
    const state = view(profile);
    if (!state.eligible) return state;
    try {
      const preview = await ctx.gateway.request(profile.node_id,'agent.deletion.preview',{agent_id:profile.agent_id});
      return {...state,...(preview.workspace ? {workspace:preview.workspace} : {})};
    } catch {
      return state;
    }
  }});
  app.route({...jsonRouteOptions(settingsHttp.deleteAgent), handler: async (req,reply) => {
    reply.header('Cache-Control','private, no-store');
    const { user, profile } = authorized(req);
    const input = body(req);
    if (!settingsHttp.deleteAgent.bodySchema.safeParse(input).success) fail(422,'invalid_agent_deletion');
    const prior = operation(profile);
    if (prior) {
      if (prior.request_id!==input.request_id || (prior.workspace_json ? JSON.parse(prior.workspace_json).witness : undefined)!==input.workspace_witness)
        fail(409,'agent_deletion_already_requested');
      return view(profile,prior);
    }
    let workspace: AgentWorkspaceWitness | undefined;
    if (input.workspace_witness!==undefined) {
      const result = await ctx.gateway.request(profile.node_id,'agent.deletion.preview',{agent_id:profile.agent_id});
      workspace = result.workspace;
      if (!workspace || workspace.witness!==input.workspace_witness) fail(409,'workspace_confirmation_changed');
    }
    let disablePlan: ReturnType<AgentLifecycles['prepareDisableForDeletionInTransaction']> | null = null;
    const saved = transaction(db,() => {
      const { profile: current } = authorized(req);
      const {state,conn,stopped,reason} = eligibility(current);
      const existing = operation(current);
      if (existing) {
        if (existing.request_id===input.request_id && existing.workspace_json===(workspace ? JSON.stringify(workspace) : null)) return existing;
        fail(409,'agent_deletion_already_requested');
      }
      if (reason || !conn) fail(409,reason ?? 'node_offline');
      if (current.node_id!==profile.node_id || state.revision!==input.expected_revision || current.profile_version!==input.expected_profile_version)
        fail(409,'agent_deletion_scope_changed');
      if (one(db,"SELECT 1 FROM agent_config_operations WHERE agent_id=? AND status IN ('pending','gateway_applied','compensating')",profile.agent_id))
        fail(409,'agent_configuration_pending');
      if (!stopped) {
        disablePlan = lifecycles.prepareDisableForDeletionInTransaction(profile.agent_id, user.id, input.request_id);
      }
      const targetRevision = disablePlan ? disablePlan.state.revision : state.revision;
      const initialState = disablePlan ? 'stopping' : 'waiting_node';
      return db.prepare(`INSERT INTO agent_deletions(agent_id,operation_id,request_id,owner_id,node_id,node_epoch,revision,profile_version,workspace_json,state)
        VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING *`).get(profile.agent_id,randomUUID(),input.request_id,profile.owner_id,profile.node_id,conn.node_epoch,
        targetRevision,current.profile_version,workspace ? JSON.stringify(workspace) : null,initialState) as Row;
    });
    ctx.gateway.trajectory.closeAgent(profile.agent_id);
    if (disablePlan) {
      const plan = disablePlan as ReturnType<AgentLifecycles['prepareDisableForDeletionInTransaction']>;
      lifecycles.dispatchDisableEffects(plan.state, user.id, plan.interrupted, plan.withdrawals);
    } else if (saved.state==='waiting_node') {
      ctx.gateway.send(profile.node_id,{type:'agent.deletion.apply',payload:deletionIntent(saved)});
    }
    return reply.code(202).send(view(profile,saved));
  }});
  app.route({...jsonRouteOptions(settingsHttp.retryDeletion), handler: (req,reply) => {
    const { profile } = authorized(req);
    const saved = operation(profile);
    if (!saved || saved.operation_id!==body(req).operation_id) fail(404,'agent_deletion_not_found');
    if (saved.state==='deleted' || saved.state==='deleting') return view(profile,saved);
    const binding = one(db,'SELECT * FROM personal_agent_bindings WHERE agent_id=?',profile.agent_id);
    const connection = ctx.gateway.nodes.get(profile.node_id);
    const conn = connection?.socket.readyState===1 && ctx.gateway.valid(connection) ? connection : undefined;
    if (!conn || !conn.agent_deletion_v1 || (binding && !conn.pa_deletion_v1)) fail(409,'node_unavailable');
    const currentState = lifecycle(db, profile.agent_id);
    const stopped = isConfirmedStopped(currentState, saved.revision);
    if (!stopped) {
      if (!conn.agent_lifecycle_v1) fail(409,'node_unavailable');
      const nextLifecycle = transaction(db, () => {
        db.prepare("UPDATE agent_lifecycle SET observed='stopping',error_code=NULL,error_detail=NULL WHERE agent_id=?").run(profile.agent_id);
        db.prepare("UPDATE agent_deletions SET state='stopping',error_detail=NULL WHERE operation_id=?").run(saved.operation_id);
        return lifecycle(db, profile.agent_id);
      });
      lifecycles.deliver(nextLifecycle);
      lifecycles.publish(nextLifecycle);
      return reply.code(202).send(view(profile,operation(profile)));
    }
    db.prepare("UPDATE agent_deletions SET state='waiting_node',error_detail=NULL WHERE operation_id=?").run(saved.operation_id);
    ctx.gateway.send(profile.node_id,{type:'agent.deletion.apply',payload:deletionIntent(saved)});
    return reply.code(202).send(view(profile,operation(profile)));
  }});
}
