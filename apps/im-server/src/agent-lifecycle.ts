import { settingsHttp } from '@nano/product-contracts/im-settings-http';
import { jsonRouteOptions } from './json-response.js';
import type { DatabaseSync } from 'node:sqlite';
import { captureTaskContextAccess, revokeLostTaskContextAccess } from './task-context-access.js';
import { markContactsChanged } from './contact-changes.js';
import type { FastifyInstance } from 'fastify';
import type { AgentLifecycleSnapshot } from '@nano/product-contracts';
import { all, body, fail, now, one, params, transaction, type ImContext, type Row } from './context.js';
import { agentAvailable, canAccessSpace, canCollaborateWithAgent } from './identity.js';
import { syncMessageFts } from './lexical-search.js';
import { advanceStoppingDeletion, clearNonBlockingFailedDeletion, failStoppingDeletion, hasBlockingAgentDeletion } from './agent-deletion.js';

/** Read the persistent execution intent without consulting runtime availability.
 * Args:
 *   db: Center business database.
 *   agentId: Existing product Agent identity.
 * Returns:
 *   The authoritative intent and its separately confirmed execution state.
 */
export function lifecycle(db:DatabaseSync,agentId:string):AgentLifecycleSnapshot {
  const row=one(db,'SELECT * FROM agent_lifecycle WHERE agent_id=?',agentId);
  if(!row)fail(404,'agent_not_found');
  return row as AgentLifecycleSnapshot;
}
/** Check execution authority without restricting historical reads.
 * Args:
 *   db: Center business database.
 *   agentId: Product Agent identity.
 *   revision: Generation captured when the work was originally admitted.
 * Returns:
 *   Whether this work belongs to the enabled generation. Missing generations
 *   remain compatible only before an Agent has ever been disabled.
 */
export function lifecycleAllows(db:DatabaseSync,agentId:string,revision:unknown):boolean {
  return generationAllowed(lifecycle(db,agentId),revision);
}

function generationAllowed(state:AgentLifecycleSnapshot,revision:unknown):boolean {
  return state.desired==='enabled' && (revision===state.revision || revision==null&&state.revision===1);
}
/** Enforce a producer's generation at the actual product write boundary.
 * Args:
 *   db: Center business database.
 *   agentId: Authenticated producer identity.
 *   revisions: Generations on the incoming fact and, when applicable, the stored message.
 * Raises:
 *   Error: HTTP 409 when this generation no longer has execution authority.
 */
export function requireLifecycle(db:DatabaseSync,agentId:string,...revisions:[unknown,...unknown[]]):void {
  const state=lifecycle(db,agentId);
  if(!revisions.every(revision=>generationAllowed(state,revision)))fail(409,'agent_lifecycle_revoked');
}
export class AgentLifecycles {
  constructor(readonly ctx:ImContext) {}
  /** Publish state only to existing readers, redacting private diagnostics. */
  publish(state:AgentLifecycleSnapshot):void {
    const profile=one(this.ctx.db,'SELECT * FROM agent_profiles WHERE agent_id=?',state.agent_id)!;
    const users=all(this.ctx.db,"SELECT * FROM users WHERE username NOT LIKE 'agent:%'").filter(user=>
      (user.owner_id===profile.owner_id && canAccessSpace(user,profile.space_id)) || canCollaborateWithAgent(this.ctx.db,user,profile));
    for(const user of users)this.ctx.gateway.broadcast([user.id],{op:'event',event_type:'agent.lifecycle.changed',data:user.owner_id===profile.owner_id?state:{...state,error_detail:null,process_instance_id:null}});
  }
  /** Deliver control directly, independently of ordinary RPC and work queues. */
  deliver(state:AgentLifecycleSnapshot):void {
    const profile=one(this.ctx.db,'SELECT node_id FROM agent_profiles WHERE agent_id=?',state.agent_id)!;
    const connection=this.ctx.gateway.nodes.get(profile.node_id);
    if(connection?.agent_lifecycle_v1)this.ctx.gateway.send(profile.node_id,{type:'agent.lifecycle.apply',payload:state});
  }
  /** Persist an authorized human change before delivering its control command.
   * Args:
   *   agentId: Agent whose owner was authenticated by the HTTP control resource.
   *   userId: Human actor recorded for audit and explicit Task suspension.
   *   input: Request identity, desired state and optimistic revision.
   *   retry: Resend the current disabled generation without advancing it.
   * Returns:
   *   The committed snapshot, independently of node confirmation.
   */
  change(agentId:string,userId:string,input:Row,retry=false):AgentLifecycleSnapshot {
    if(typeof input.request_id!=='string'||!input.request_id.trim()||input.request_id.length>200)fail(422,'request_id_required');
    if(!retry&&!settingsHttp.changeLifecycle.bodySchema.safeParse(input).success)fail(422,'invalid_lifecycle_change');
    const intent=retry?'retry':input.enabled?'enabled':'disabled';
    let interrupted: ReturnType<ImContext['messaging']['interruptRetries']> = [];
    let withdrawals: ReturnType<typeof revokeLostTaskContextAccess> = [];
    const state=transaction(this.ctx.db,()=>{
      const current=lifecycle(this.ctx.db,agentId);
      if (hasBlockingAgentDeletion(this.ctx.db, agentId)) fail(409,'agent_deletion_requested');
      clearNonBlockingFailedDeletion(this.ctx.db, agentId);
      const prior=one(this.ctx.db,'SELECT * FROM agent_lifecycle_requests WHERE agent_id=? AND request_id=?',agentId,input.request_id);
      if(prior) {
        if(prior.intent!==intent)fail(409,'request_id_reused');
        return current;
      }
      if(retry&&current.desired!=='disabled')fail(409,'agent_not_disabled');
      if(!retry&&current.revision!==input.expected_revision)fail(409,{code:'revision_conflict',current_revision:current.revision});
      if(intent==='enabled'&&current.desired==='disabled'&&(current.observed!=='disabled'||current.applied_revision!==current.revision))fail(409,'stop_not_confirmed');
      if(!retry&&intent!==current.desired) {
        const before=captureTaskContextAccess(this.ctx.db,{agentIds:[agentId]});
        const revision=current.revision+1;
        const profile=one(this.ctx.db,'SELECT node_id FROM agent_profiles WHERE agent_id=?',agentId)!;
        const connection=this.ctx.gateway.nodes.get(profile.node_id);
        const unsupported=connection&&!connection.agent_lifecycle_v1;
        this.ctx.db.prepare(`UPDATE agent_lifecycle SET desired=?,revision=?,disabled_through_revision=?,request_id=?,actor_user_id=?,requested_at=?,observed=?,confirmed_at=NULL,error_code=?,error_detail=? WHERE agent_id=?`).run(
          intent,revision,intent==='disabled'?revision:current.disabled_through_revision,input.request_id,userId,now(),intent==='enabled'?'enabling':unsupported?'stop_unconfirmed':'stopping',unsupported?'node_upgrade_required':null,unsupported?'Update this node to confirm all managed execution has stopped':null,agentId);
        if(intent==='disabled') {
          interrupted=this.ctx.messaging.interruptRetries(agentId);
          this.ctx.db.prepare("UPDATE agent_event_deliveries SET status='dropped_disabled',delivered_at=? WHERE agent_id=? AND status='queued'").run(now(),agentId);
        }
        withdrawals=revokeLostTaskContextAccess(this.ctx.db,before,userId,m=>this.ctx.messaging.queueTaskNotice(m));
      }
      if(retry&&current.observed==='stop_unconfirmed'&&current.error_code!=='node_upgrade_required') {
        this.ctx.db.prepare("UPDATE agent_lifecycle SET observed='stopping',error_code=NULL,error_detail=NULL WHERE agent_id=?").run(agentId);
      }
      const saved=lifecycle(this.ctx.db,agentId);
      this.ctx.db.prepare('INSERT INTO agent_lifecycle_requests VALUES(?,?,?,?)').run(agentId,input.request_id,intent,saved.revision);
      return saved;
    });
    // The persistent barrier and control frame precede any graph projection work.
    this.deliver(state);
    for (const frame of interrupted) this.ctx.messaging.publishCommitted(frame);
    if(withdrawals.length)this.ctx.messaging.publishMessages(withdrawals,{deferDelivery:true});
    if(state.desired==='disabled') {
      this.interruptMessages(agentId);
      this.ctx.credentialRequests?.expireForAgent(agentId);
      this.ctx.gateway.tasks.freezeAgent(agentId,userId,state.revision);
    }
    this.publish(state);
    markContactsChanged(this.ctx.db);
    return state;
  }

  /** Transition an Agent into stopping state inside a caller-owned deletion transaction.
   * Args:
   *   agentId: Target Agent identity being permanently deleted.
   *   userId: Human owner authorizing the one-step stop-and-delete request.
   *   requestId: Idempotency key from the deletion request.
   * Returns:
   *   Committed lifecycle snapshot plus post-commit notification payloads.
   */
  prepareDisableForDeletionInTransaction(agentId: string, userId: string, requestId: string): {
    state: AgentLifecycleSnapshot;
    interrupted: ReturnType<ImContext['messaging']['interruptRetries']>;
    withdrawals: ReturnType<typeof revokeLostTaskContextAccess>;
    transitioned: boolean;
  } {
    const current = lifecycle(this.ctx.db, agentId);
    const confirmedStopped =
      current.desired === 'disabled' &&
      current.observed === 'disabled' &&
      current.applied_revision === current.revision;
    if (confirmedStopped) {
      return { state: current, interrupted: [], withdrawals: [], transitioned: false };
    }
    let interrupted: ReturnType<ImContext['messaging']['interruptRetries']> = [];
    let withdrawals: ReturnType<typeof revokeLostTaskContextAccess> = [];
    if (current.desired !== 'disabled') {
      const before = captureTaskContextAccess(this.ctx.db, { agentIds: [agentId] });
      const revision = current.revision + 1;
      this.ctx.db.prepare(
        `UPDATE agent_lifecycle SET desired='disabled',revision=?,disabled_through_revision=?,request_id=?,actor_user_id=?,requested_at=?,observed='stopping',confirmed_at=NULL,error_code=NULL,error_detail=NULL WHERE agent_id=?`,
      ).run(revision, revision, `delete:${requestId}`.slice(0, 200), userId, now(), agentId);
      interrupted = this.ctx.messaging.interruptRetries(agentId);
      this.ctx.db.prepare(
        "UPDATE agent_event_deliveries SET status='dropped_disabled',delivered_at=? WHERE agent_id=? AND status='queued'",
      ).run(now(), agentId);
      withdrawals = revokeLostTaskContextAccess(this.ctx.db, before, userId, (m) =>
        this.ctx.messaging.queueTaskNotice(m),
      );
    } else if (current.observed === 'stop_unconfirmed') {
      this.ctx.db.prepare(
        "UPDATE agent_lifecycle SET observed='stopping',error_code=NULL,error_detail=NULL WHERE agent_id=?",
      ).run(agentId);
    }
    const saved = lifecycle(this.ctx.db, agentId);
    return { state: saved, interrupted, withdrawals, transitioned: true };
  }

  /** Publish stop notifications and deliver `agent.lifecycle.apply` after a deletion transaction commits. */
  dispatchDisableEffects(
    state: AgentLifecycleSnapshot,
    userId: string,
    interrupted: ReturnType<ImContext['messaging']['interruptRetries']>,
    withdrawals: ReturnType<typeof revokeLostTaskContextAccess>,
  ): void {
    this.deliver(state);
    for (const frame of interrupted) this.ctx.messaging.publishCommitted(frame);
    if (withdrawals.length) this.ctx.messaging.publishMessages(withdrawals, { deferDelivery: true });
    this.interruptMessages(state.agent_id);
    this.ctx.credentialRequests?.expireForAgent(state.agent_id);
    this.ctx.gateway.tasks.freezeAgent(state.agent_id, userId, state.revision);
    this.publish(state);
    markContactsChanged(this.ctx.db);
  }
  private interruptMessages(agentId:string):void {
    const messages=all(this.ctx.db,"SELECT m.* FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE u.username=? AND (m.delivery_status='running' OR m.awaiting_permission_at IS NOT NULL)",`agent:${agentId}`);
    for(const message of messages) {
      if(JSON.parse(message.permission_request_json??'[]')[0]?.worker) {
        this.ctx.messaging.workerPermissions.finish(this.ctx.messaging.message(message.id),'cancelled');
        continue;
      }
      const permissions=JSON.parse(message.permission_request_json??'[]').map((permission:Row)=>['pending','submitted'].includes(permission.status)?{...permission,status:'invalidated',reason:'agent_disabled'}:permission);
      this.ctx.db.prepare("UPDATE messages SET delivery_status='failed',awaiting_permission_at=NULL,permission_request_json=? WHERE id=?").run(JSON.stringify(permissions),message.id);
      syncMessageFts(this.ctx.db, message.id);
      this.ctx.messaging.event(message.conversation_id,message.id,'message.completed',{...this.ctx.messaging.message(message.id),interruption_reason:'agent_disabled'},'failed');
    }
  }
  /** Apply an observation from the currently authenticated node connection.
   * Args:
   *   agentId: Agent ownership already checked by Gateway.
   *   input: Report bound to the intended revision and process instance.
   * Returns:
   *   The current snapshot after rejecting stale or incompatible observations.
   */
  report(agentId:string,input:Row):AgentLifecycleSnapshot {
    const state=lifecycle(this.ctx.db,agentId);
    if(input.revision!==state.revision)fail(409,'lifecycle_revision_stale');
    const allowed=state.desired==='enabled'?['enabling','enabled']:['stopping','disabled','stop_unconfirmed'];
    if(!allowed.includes(input.observed))fail(409,'lifecycle_report_conflict');
    if(input.process_instance_id!==null&&(typeof input.process_instance_id!=='string'||!input.process_instance_id))fail(422,'process_instance_id_required');
    if(input.observed!=='enabling'&&state.process_instance_id!==null&&input.process_instance_id!==state.process_instance_id)fail(409,'lifecycle_process_stale');
    if(state.observed==='disabled'&&input.observed!=='disabled')return state;
    if(state.desired==='enabled'&&input.process_instance_id===null)fail(422,'process_instance_id_required');
    this.ctx.db.prepare('UPDATE agent_lifecycle SET observed=?,applied_revision=?,process_instance_id=?,confirmed_at=?,error_code=?,error_detail=? WHERE agent_id=?').run(input.observed,['enabled','disabled'].includes(input.observed)?state.revision:state.applied_revision,input.process_instance_id,['enabled','disabled'].includes(input.observed)?now():null,input.error_code??null,input.error_detail??null,agentId);
    const saved=lifecycle(this.ctx.db,agentId);markContactsChanged(this.ctx.db);this.publish(saved);
    if (saved.desired === 'disabled' && saved.observed === 'disabled' && saved.applied_revision === saved.revision) {
      advanceStoppingDeletion(this.ctx, agentId, saved.revision);
    } else if (saved.desired === 'disabled' && saved.observed === 'stop_unconfirmed') {
      failStoppingDeletion(this.ctx, agentId, saved.revision, saved.error_detail ?? 'Stop could not be confirmed');
    }
    return saved;
  }

  /**
   * Recover agent lifecycle inside a caller-owned transaction after a pre-purge deletion failure.
   *
   * If one-step deletion automatically stopped a running agent (`autoStopped === true`), advances
   * lifecycle back to `desired='enabled', observed='enabling'` so the node re-enables without restart.
   * If the agent was already manually disabled (`autoStopped === false`), clears `stop_unconfirmed`
   * so manual enable and edits are unblocked.
   */
  restoreAfterPrePurgeDeletionFailureInTransaction(agentId: string, autoStopped: boolean): AgentLifecycleSnapshot | null {
    const current = one(this.ctx.db, 'SELECT * FROM agent_lifecycle WHERE agent_id=?', agentId) as AgentLifecycleSnapshot | undefined;
    if (!current) return null;
    if (autoStopped) {
      const nextRevision = current.revision + 1;
      this.ctx.db
        .prepare(
          "UPDATE agent_lifecycle SET desired='enabled',revision=?,observed='enabling',confirmed_at=NULL,error_code=NULL,error_detail=NULL WHERE agent_id=?",
        )
        .run(nextRevision, agentId);
      return lifecycle(this.ctx.db, agentId);
    }
    if (current.desired === 'disabled' && current.observed === 'stop_unconfirmed') {
      this.ctx.db
        .prepare(
          "UPDATE agent_lifecycle SET observed='disabled',applied_revision=revision,confirmed_at=COALESCE(confirmed_at,?),error_code=NULL,error_detail=NULL WHERE agent_id=?",
        )
        .run(now(), agentId);
      return lifecycle(this.ctx.db, agentId);
    }
    return null;
  }
}
/** Register independent lifecycle resources using existing human identity and ACLs.
 * Args:
 *   app: IM HTTP server.
 *   ctx: Shared business authority, transport and Task services.
 */
export function registerAgentLifecycleRoutes(app:FastifyInstance,ctx:ImContext):void {
  const service=new AgentLifecycles(ctx);
  const authorize=(req:any,write:boolean)=>{
    const user=ctx.identity.authenticateRequest(req),profile=one(ctx.db,'SELECT * FROM agent_profiles WHERE agent_id=?',params(req).agent_id);
    const canRead=!!profile&&agentAvailable(ctx.db,profile)&&((user.owner_id===profile.owner_id&&canAccessSpace(user,profile.space_id))||canCollaborateWithAgent(ctx.db,user,profile));
    if(!canRead)fail(404,'agent_not_found');
    if(write&&(user.username.startsWith('agent:')||user.owner_id!==profile.owner_id))fail(403,'agent_owner_required');
    return {user,profile};
  };
  app.route({...jsonRouteOptions(settingsHttp.lifecycle), handler: async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');const {user,profile}=authorize(req,false);
    const state=lifecycle(ctx.db,profile.agent_id);
    return user.owner_id===profile.owner_id?state:{...state,error_detail:null,process_instance_id:null};
  }});
  for(const operation of [settingsHttp.changeLifecycle,settingsHttp.retryLifecycle])app.route({...jsonRouteOptions(operation),handler:async(req,reply)=>{
    const retry = operation === settingsHttp.retryLifecycle;
    const {user,profile}=authorize(req,true),state=service.change(profile.agent_id,user.id,body(req),retry);
    reply.header('Cache-Control','private, no-store').code(state.applied_revision===state.revision&&state.observed===state.desired?200:202);return state;
  }});
}
