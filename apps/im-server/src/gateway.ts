import {SignatureJobs} from './agent-signatures.js';
import { directoryAccess, directoryAgents } from './agent-directory.js';
import {captureContactChanges, contactsRevision} from './contact-changes.js';
import {captureDynamicGroupTitles} from './conversation-name.js';
import type {ToNodeRequest} from '@nano/product-contracts/im-chat-http';
import { chatRelayHttp, GatewayReplyError, decodeRelayInput, checkNodeChatOperation, checkNodeNotice, checkGatewayReply, receiptStatus, imToNodeFrame, nodeToImFrame, nodeRegistration, nodeRegistrationAck, userControl, userEventFrame, userPong, userResync, userStreamReady, USER_STREAM_CLOSE_CODES, type UserStreamCloseCode, USER_STREAM_CLOSE_REPLACED, USER_STREAM_CLOSE_REPLACED_REASON } from '@nano/product-contracts/im-chat-http';
import { cancelChatRelay, canAgentAccessConversation, canDeliverRelayToNode, chatAllowed, publishCollaborationScopeTransitionEffects, reconcileMessageDeliveryStatus, type ScopeTransitionEffects } from './collaboration.js';
import { convergeAgentProfileFromNode } from './control.js';
import { readAgentProfile } from './configuration-records.js';
import {
  desensitizedFailureNoticeContent,
  isRelayAddressedToAgent,
  isViewerAgentOwner,
  projectAgentHealthForViewer,
  projectFailureNoticeForViewer,
  recordBounceIfAllowed,
  shouldAdvanceCoalescedAnchor,
  upsertAgentHealth,
} from './agent-health.js';
import { classifyAgentFailure, type AgentFailureCategory } from '@nano/product-contracts';
import {registerWorkRedactions} from './work-sync.js';
import { sortedJsonAscii } from '@nano/product-contracts/serialization';
import { NodeRpc } from './node-rpc.js';
import { catalogReads } from './catalog-reads.js';
import { readNodeCreationCapabilities } from './agent-creation.js';
import { settingsConnection } from './agent-settings.js';
import { isRecord } from './node-rpc-values.js';
import {reportAgentDeletion, requireDeletionOperation, resumableAgentDeletions} from './agent-deletion.js';
import { AgentLifecycles, lifecycle, lifecycleAllows, requireLifecycle } from './agent-lifecycle.js';
import { conversationAccess, conversationReaderIds, conversationRowAccess, directAgentOwners, qualifiedUser, readableConversationIds } from './conversation-access.js';
import { captureTaskContextAccess, revokeLostTaskContextAccess } from './task-context-access.js';
import type { AgentHealthSummary, ChatMessage, TaskExecutionState } from '@nano/product-contracts';
import { isDeepStrictEqual } from 'node:util';
import { canViewAgentWork, accountEnabled, defaultSpace, canAccessSpace, canActorAccess, currentActorCanAccess, ownerAccount, agentAvailable } from "./identity.js";
import { isTrustedBrowserOrigin } from "./server.js";
import { syncMessageFts } from './lexical-search.js';
import { ChatStreaming } from './chat-streaming.js';
import type { ChatStreamReceipt } from '@nano/product-contracts';
import { randomBytes, randomUUID } from "node:crypto";
import nodeProcess from "node:process";
import type { FastifyInstance } from "fastify";
import type WebSocket from "ws";
import { all, chatId, one, now, fail, query, rateLimitSource, transaction, type Row, type ImContext } from "./context.js";
import { threadAddressesAgent, threadRelayMetadata } from "./threads.js";
import { TaskGraphService, TaskGraphError } from "./task-graphs.js";
import { Work } from "./work.js";
import { projectBroadcastNotificationHints, projectReplayNotificationHints } from "./notification-projector.js";
import {canonicalAgentConfiguration, interactiveResponse, decodeAgentPublication, type AgentPublication} from "@nano/product-contracts";
import { TrajectoryObservers } from './trajectory.js';
import { attachHumanAvatars } from './human-avatar-projection.js';
export type Connection = {
  socket: WebSocket;
  owner_id: string;
  node_id: string;
  node_epoch: number;
  token: string;
  connectedAt?: number;
  lastSeen: number;
  managedWindows?: boolean;
  agent_lifecycle_v1?: boolean;
  agent_deletion_v1?: boolean;
  workEdgeRelay?: boolean;
};
type Browser = {
  socket: WebSocket;
  userId: string;
  sessionId: string;
  ready: boolean;
  cursor: number;
  connectedAt: number;
  lastSeen: number;
};
/** Send a declared close frame without changing the socket's admission or ownership. */
export function closeUserStream(socket: WebSocket, ...frame: [code: UserStreamCloseCode, reason?: string]) {
  socket.close(...frame);
}

export class Gateway {
  private readonly chat: ChatStreaming<Connection>;
  readonly nodes = new Map<string, Connection>();
  readonly browsers = new Set<Browser>();
  static readonly USER_WS_MAX_CONNECTIONS = 5;
  static readonly USER_WS_BUSY_RETRY_AFTER_SECONDS = 30;
  static readonly USER_WS_CLOSE_REPLACED = USER_STREAM_CLOSE_REPLACED;
  static readonly USER_WS_CLOSE_REPLACED_REASON = USER_STREAM_CLOSE_REPLACED_REASON;
  activeUserBrowserCount(userId: string): number {
    let active = 0;
    for (const browser of this.browsers) {
      if (browser.socket.readyState === 3) {
        this.browsers.delete(browser);
        continue;
      }
      if (browser.userId === userId && browser.socket.readyState === 1) active += 1;
    }
    return active;
  }
  /** Evict the least-recently-active open user sockets so a newly admitted window/device never hits a 503 wall.
   *
   * Args:
   *   userId: Authenticated human user ID whose live sockets are bounded.
   *   maxRemaining: Maximum number of existing OPEN sockets allowed to remain after eviction.
   * Returns:
   *   Number of existing sockets evicted with Close(4009, "replaced").
   */
  evictOldestUserBrowsers(userId: string, maxRemaining: number): number {
    const active: Browser[] = [];
    for (const browser of this.browsers) {
      if (browser.socket.readyState === 3) {
        this.browsers.delete(browser);
        continue;
      }
      if (browser.userId === userId && browser.socket.readyState === 1) {
        active.push(browser);
      }
    }
    const excess = active.length - Math.max(0, maxRemaining);
    if (excess <= 0) return 0;
    active.sort((a, b) => (a.lastSeen - b.lastSeen) || (a.connectedAt - b.connectedAt));
    for (let i = 0; i < excess; i++) {
      const victim = active[i]!;
      this.browsers.delete(victim);
      closeUserStream(victim.socket, Gateway.USER_WS_CLOSE_REPLACED, Gateway.USER_WS_CLOSE_REPLACED_REASON);
    }
    return excess;
  }
  private readonly rpc = new NodeRpc<Connection>({
    current: nodeId => this.nodes.get(nodeId),
    windows: nodeId => this.nodes.get(nodeId)?.managedWindows === true,
    send: (nodeId, frame) => this.send(nodeId, frame),
    updating: nodeId => !!this.ctx.updates?.gate(nodeId),
    onLateReply: event => {
      nodeProcess.stderr.write(
        `[im-gateway] node=${event.nodeId} late_reply command=${event.command} type=${event.responseType} request_id=${event.requestId} reason=${event.reason} timeout_ms=${event.timeoutMs} late_by_ms=${event.ageMs}\n`,
      );
    },
  });
  readonly request = this.rpc.request;
  readonly work: Work;
  readonly trajectory: TrajectoryObservers;
  readonly tasks: TaskGraphService;
  channelHandler?: (type: string, payload: Row) => Row | Promise<Row>;
  channelInitialize?: (nodeId: string) => void;
  eventSourceHandler?: (connection: Connection, type: string, payload: Row) => Row | Promise<Row>;
  eventSourceInitialize?: (nodeId: string) => void;
  private readonly signatures: SignatureJobs;
  constructor(readonly ctx: ImContext) {
    this.signatures=new SignatureJobs(ctx);
    this.chat=new ChatStreaming(ctx.db,ctx.messaging?.records,{
      observeStart:(agent,message,source,run)=>ctx.usageFacts?.chatStart(agent,message,source,run),
      observeEnd:(agent,message,outcome,error,elapsed)=>ctx.usageFacts?.chatEnd(agent,message,outcome,error,elapsed),
      workerPermissions:ctx.messaging?.workerPermissions,
      requireAgent:(connection,id)=>{const agent=this.requireAgent(connection,id);return {agent_id:agent.agent_id,work_mode:agent.work_mode};},
      requirePersonalConversation:(agentId,cid)=>{
        const binding=one(ctx.db,'SELECT * FROM personal_agent_bindings WHERE agent_id=?',agentId);
        if(binding&&!ctx.personal!.ownerConversation(binding,cid))fail(403,'personal_reviewed_delivery_required');
      },
      agentUserId:id=>ctx.messaging.agentUser(id).id,resolveTarget:(id,target)=>ctx.messaging.resolveTarget(id,target),
      access:(connection,cid,id)=>{ctx.messaging.access({...connection,kind:'gateway'},cid,id,'write');},
      groupReply:(id,options)=>this.groupReply(id,options),
      publishCommitted:frame=>ctx.messaging.publishCommitted(frame),
      wakePersonalEvent:eventId=>ctx.messaging.wakePersonalEvent(eventId),
      deliverRelays:relays=>ctx.messaging.deliverRelays(relays),
    });
    this.work = new Work(ctx);
    this.trajectory = new TrajectoryObservers(ctx);
    const runtimeReads = new Map<string, { connection: Connection; read: Promise<TaskExecutionState> }>();
    this.tasks = new TaskGraphService(ctx.db,ctx.messaging,undefined,{
      now:ctx.now,
      runtime:async agentId=>{
        const agent=one(ctx.db,'SELECT node_id FROM agent_profiles WHERE agent_id=? AND is_stale=0',agentId);
        const connection=agent&&this.nodes.get(agent.node_id);
        if(!connection||!this.valid(connection))return {state:'offline'};
        const pending = runtimeReads.get(agentId);
        if (pending?.connection === connection) return pending.read;
        const read = this.request(agent.node_id, 'task.execution.state', {agent_id:agentId})
          .then(({ state }): TaskExecutionState => ({state: state === 'running' || state === 'idle' ? state : 'unknown'}))
          .finally(() => {
            if (runtimeReads.get(agentId)?.connection === connection) runtimeReads.delete(agentId);
          });
        runtimeReads.set(agentId, {connection, read});
        return read;
      },
      inspect:async input=>{
        const agent=one(ctx.db,'SELECT node_id FROM agent_profiles WHERE agent_id=? AND is_stale=0',input.agent_id);
        if(!agent)throw new Error('Task owner is unavailable');
        const proof=await this.request(agent.node_id,'task.wait.validate',input);
        if(proof.error)throw new Error(proof.error);
        if (typeof proof.valid !== 'boolean' || typeof proof.checked_at !== 'string') throw new Error('Invalid task wait inspection');
        return {...proof, valid:proof.valid, checked_at:proof.checked_at};
      },
      changed:change=>{
        for(const row of all(ctx.db,'SELECT agent_id,node_id FROM agent_profiles WHERE is_stale=0')) if(change.agent_ids.includes(row.agent_id))
          this.send(row.node_id,{type:'task.execution.changed',payload:{...change,agent_id:row.agent_id}});
      },
    });
    for(const state of all(ctx.db,"SELECT * FROM agent_lifecycle WHERE desired='disabled'"))this.tasks.freezeAgent(state.agent_id,state.actor_user_id,state.revision,false);
  }
  isOnline(id: string) {
    return this.nodes.has(id);
  }
  authenticate(token: string): Row | null {
    for (const c of this.nodes.values())
      if (c.token === token && this.valid(c))
        return {
          owner_id: c.owner_id,
          node_id: c.node_id,
          node_epoch: c.node_epoch,
        };
    return null;
  }
  valid(c: Connection) {
    const r = one(
      this.ctx.db,
      "SELECT s.owner_id,s.node_epoch FROM node_binding_state s LEFT JOIN nodes n ON n.node_id=s.node_id WHERE s.node_id=? AND (n.node_id IS NULL OR n.revoked_at IS NULL)",
      c.node_id,
    );
    return (
      !!r &&
      r.owner_id === c.owner_id &&
      r.node_epoch === c.node_epoch &&
      accountEnabled(ownerAccount(this.ctx.db, r.owner_id))
    );
  }
  write(socket: WebSocket, frame: Row) {
    if (socket.readyState !== 1) return false;
    if (socket.bufferedAmount > 4 * 1024 * 1024) {
      closeUserStream(socket, USER_STREAM_CLOSE_CODES.tryAgainLater, "outbound backlog");
      return false;
    }
    if (frame.op === 'event') {
      // An old or malformed durable event must not abort the mutation or poison replay for this viewer.
      try {
        if (!userEventFrame(frame)) throw new TypeError('invalid IM user event');
      } catch {
        socket.send(JSON.stringify(userResync.frame('invalid_event')));
        return false;
      }
    } else if (frame.type !== undefined) {
      imToNodeFrame(frame);
      if (frame.type === 'relay.message') decodeRelayInput(frame.payload);
      else checkNodeNotice(frame.type,frame.payload);
    }
    socket.send(JSON.stringify(frame));
    return true;
  }
  send(nodeId: string, frame: ToNodeRequest): boolean;
  send(nodeId: string, frame: Row): boolean {
    const c = this.nodes.get(nodeId);
    if(frame.type==='agent.work.stop'&&!lifecycleAllows(this.ctx.db,frame.payload.agent_id,frame.payload.lifecycle_revision))return false;
    if(frame.type==='agent.work.permission'&&!lifecycleAllows(this.ctx.db,frame.payload.root_agent_id,frame.payload.lifecycle_revision))return false;
    if (frame.type === "relay.message") {
      if (this.ctx.updates?.gate(nodeId)) return false;
      if (!canDeliverRelayToNode(this.ctx.db, nodeId, frame.payload)) return false;
    }
    if (frame.type === "node.streaming_delta" && frame.payload?.kind === "permission_response") {
      const message = one(this.ctx.db, "SELECT m.conversation_id,u.username FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE m.id=?", frame.payload.message_id);
      const profile = message?.username?.startsWith("agent:") ? one(this.ctx.db, "SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=?", message.username.slice(6), nodeId) : undefined;
      const conversation = message ? one(this.ctx.db, "SELECT * FROM conversations WHERE id=?", message.conversation_id) : undefined;
      if (!canAgentAccessConversation(this.ctx.db, profile, conversation) || !lifecycleAllows(this.ctx.db,profile!.agent_id,frame.payload.lifecycle_revision)) return false;
    }
    return !!c && this.valid(c) && this.write(c.socket, frame);
  }
  closeUser(id: string) {
    this.trajectory.closeUser(id);
    for (const b of this.browsers) if (b.userId === id) closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
  }
  closeSession(id: string) {
    this.trajectory.closeSession(id);
    for (const b of this.browsers) if (b.sessionId === id) closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
  }
  /** Persist loss of the current connection before closing its transport.
   *
   * Args:
   *   connection: Socket owner; a replaced connection cannot take its successor offline.
   *   reason: Local diagnostic category, never remote payload text.
   */
  disconnect(connection: Connection, reason = "connection_closed") {
    this.rpc.disconnect(connection);
    this.trajectory.closeDevice(connection);
    if (this.nodes.get(connection.node_id) !== connection) return;
    this.nodes.delete(connection.node_id);
    this.work.disconnect(connection);
    this.ctx.messaging.delivery.disconnect(connection.node_id);
    this.ctx.db.prepare("UPDATE nodes SET status='offline',last_error=? WHERE node_id=?")
      .run(reason, connection.node_id);
    this.publishNodeStatus(connection, "offline", { last_error: reason });
  }
  private publishNodeStatus(connection: Connection, status: string, extra: Row = {}) {
    this.broadcast([connection.owner_id], {
      op: "event", event_type: "node.status_changed",
      data: { node_id: connection.node_id, status, ...extra },
    });
    this.sendAgentStatuses({kind: 'node', nodeId: connection.node_id, ownerId: connection.owner_id, status});
  }
  publishAgentHealth(agentId: string, nodeId: string, health: AgentHealthSummary) {
    this.sendAgentStatuses({kind: 'health', agentId, nodeId, health});
  }
  publishPersonalRuntimeAvailability(agentId: string, nodeId: string, available: boolean) {
    this.sendAgentStatuses({kind: 'runtime', agentId, nodeId, runtimeUnavailable: !available});
  }

  // Presence has no durable cursor or notification hint. A whole node transition
  // can share the same session and project checks without changing the wire format.
  private sendAgentStatuses(change:
    | {kind: 'node'; nodeId: string; ownerId: string; status: string}
    | {kind: 'health'; agentId: string; nodeId: string; health: AgentHealthSummary}
    | {kind: 'runtime'; agentId: string; nodeId: string; runtimeUnavailable: boolean}
    | {kind: 'replay'; browser: Browser; viewer: Row}
  ) {
    const db = this.ctx.db;
    const replay = change.kind === 'replay';
    let browsers = replay ? [change.browser] : [...this.browsers].filter(b => b.ready);
    if (!browsers.length) return;
    // Replay is already authenticated by the resume handler.
    if (!replay) {
      const valid = this.validBrowserSessionIds(browsers.map(b => b.sessionId));
      browsers = browsers.filter(b => {
        if (valid.has(b.sessionId)) return true;
        closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
        return false;
      });
      if (!browsers.length) return;
    }
    const viewers = replay ? [change.viewer] : all(db, `SELECT id, owner_id, membership_status FROM users
      WHERE id IN (SELECT value FROM json_each(?)) AND membership_status='active'
        AND username NOT LIKE 'agent:%' AND username NOT LIKE 'shadow:%' AND username!='system'`,
      JSON.stringify(browsers.map(b => b.userId)));
    const byId = new Map(viewers.map(v => [v.id, v]));
    const agents = directoryAgents(db, change);
    const allowed = directoryAccess(db, agents, viewers.map(v => v.id));
    for (const agent of agents) {
      const nodeId = replay ? agent.node_id : change.nodeId;
      const status = 'status' in change ? change.status : agent.status ?? (!replay && this.isOnline(nodeId) ? 'online' : 'offline');
      const health = 'health' in change ? change.health : agent.state ? {...agent, state: agent.state} : null;
      const includeRuntimeUnavailable = 'runtimeUnavailable' in change || !!agent.binding_id;
      const runtimeUnavailable = 'runtimeUnavailable' in change ? change.runtimeUnavailable : !!agent.runtime_unavailable;
      const lifecycleFlags = replay
        ? {
            lifecycle_disabled: !!agent.lifecycle_disabled,
            lifecycle_stopping: !!agent.lifecycle_stopping,
          }
        : {};
      for (const b of browsers) {
        const viewer = byId.get(b.userId);
        if (!viewer || !allowed(viewer, agent)) continue;
        const isOwner = viewer.owner_id === agent.owner_id;
        const projected = projectAgentHealthForViewer(health, isOwner, {includeHealthy: !replay});
        this.write(b.socket, {op:'event', event_type:'agent.status_changed', data:{
          agent_id:agent.agent_id, node_id:nodeId, status,
          ...lifecycleFlags,
          ...(includeRuntimeUnavailable ? { runtime_unavailable: runtimeUnavailable } : {}),
          ...(projected ? {health:projected} : {}),
        }});
      }
    }
  }
  revokeNode(id: string) {
    const connection = this.nodes.get(id);
    if (!connection) return;
    this.disconnect(connection, "authority_revoked");
    connection.socket.close(1008, "authority_revoked");
  }
  revokeOwner(id: string) {
    for (const c of this.nodes.values()) if (c.owner_id === id) this.revokeNode(c.node_id);
    this.closeUser(id);
  }
  broadcast(audience: string[] | 'conversation-readers', frame: Row) {
    const ready = Array.from(this.browsers).filter(b => b.ready && !(frame.event_id && frame.event_id <= b.cursor));
    if (!ready.length) return;
    const db = this.ctx.db;
    const chat = audience === 'conversation-readers';
    const readers = new Set(chat
      ? conversationReaderIds(db, frame.conversation_id, new Set(ready.map(b => b.userId)))
      : audience);
    const recipients = ready.filter(b => readers.has(b.userId));
    if (!recipients.length) return;

    const validSessions = this.validBrowserSessionIds([...new Set(recipients.map(b => b.sessionId))]);
    // Membership removal/deletion notices can reach former members. Only those
    // data-only frames need a separate space check beyond conversation access.
    const space = !chat && !frame.conversation_id && frame.data?.conversation_id
      ? one(db, "SELECT space_id FROM conversations WHERE id=?", frame.data.conversation_id)?.space_id
      : undefined;
    const isWorkEvent = frame.event_type === "agent.work.updated";
    const workProfile = isWorkEvent
      ? one(db, "SELECT * FROM agent_profiles WHERE agent_id=?", frame.data?.agent_id)
      : undefined;
    const workOwner = isWorkEvent && workProfile ? ownerAccount(db, workProfile.owner_id) : undefined;
    const workProfileAvailable = isWorkEvent
      ? !!workProfile && !workProfile.is_stale && canAccessSpace(workOwner, workProfile.space_id)
      : false;
    if (isWorkEvent && !workProfileAvailable) {
      for (const b of recipients) {
        if (!validSessions.has(b.sessionId)) closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
      }
      return;
    }
    const workPersonalBinding = isWorkEvent && workProfile
      ? one(db, "SELECT owner_user_id FROM personal_agent_bindings WHERE agent_id=?", workProfile.agent_id)
      : undefined;

    const targetConversation = !chat && frame.conversation_id
      ? one(db, "SELECT * FROM conversations WHERE id=?", frame.conversation_id)
      : undefined;
    if (!chat && frame.conversation_id && !targetConversation) {
      for (const b of recipients) {
        if (!validSessions.has(b.sessionId)) closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
      }
      return;
    }

    const needUsers = space !== undefined || isWorkEvent || !!targetConversation;
    const uniqueRecipientUserIds = [...new Set(recipients.map(b => b.userId))];
    const workScope = isWorkEvent && workProfile ? (workProfile.collaboration_scope ?? "team") : undefined;
    const workProjectViewerIds =
      isWorkEvent && workProfile && !workPersonalBinding && workScope === "project" && uniqueRecipientUserIds.length
        ? new Set(
            all(
              db,
              `SELECT DISTINCT p_viewer.user_id
               FROM conversation_participants p_viewer
               JOIN conversations c ON c.id=p_viewer.conversation_id
               JOIN conversation_participants p_agent ON p_agent.conversation_id=c.id
               JOIN users u_agent ON u_agent.id=p_agent.user_id
               WHERE c.type='group' AND c.visibility='private' AND c.external_source IS NULL AND c.dissolved_at IS NULL
                 AND u_agent.username=?
                 AND p_viewer.user_id IN (SELECT value FROM json_each(?))`,
              `agent:${workProfile.agent_id}`,
              JSON.stringify(uniqueRecipientUserIds),
            ).map(r => String(r.user_id)),
          )
        : undefined;
    const usersById = new Map<string, Row>();
    if (needUsers && uniqueRecipientUserIds.length) {
      for (const row of all(
        db,
        "SELECT * FROM users WHERE id IN (SELECT value FROM json_each(?))",
        JSON.stringify(uniqueRecipientUserIds),
      )) {
        usersById.set(String(row.id), row);
      }
    }
    const targetParticipantIds = targetConversation && uniqueRecipientUserIds.length
      ? new Set(
          all(
            db,
            "SELECT user_id FROM conversation_participants WHERE conversation_id=? AND user_id IN (SELECT value FROM json_each(?))",
            targetConversation.id,
            JSON.stringify(uniqueRecipientUserIds),
          ).map(r => String(r.user_id)),
        )
      : undefined;
    const targetObserverOwnerIds = targetConversation
      ? new Set(directAgentOwners(db, targetConversation))
      : undefined;

    const eligibleBrowsers: Browser[] = [];
    for (const b of recipients) {
      if (!validSessions.has(b.sessionId)) {
        closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
        continue;
      }
      const viewer = needUsers ? usersById.get(b.userId) : undefined;
      if (space !== undefined && !currentActorCanAccess(db, viewer, space)) continue;
      if (isWorkEvent) {
        if (!viewer || viewer.username?.startsWith('agent:') || !workProfile) continue;
        if (workPersonalBinding) {
          if (workPersonalBinding.owner_user_id !== viewer.id || !canAccessSpace(viewer, workProfile.space_id)) continue;
        } else if (viewer.owner_id === workProfile.owner_id) {
          if (!canAccessSpace(viewer, workProfile.space_id)) continue;
        } else if (
          viewer.membership_status !== 'active'
          || workOwner?.membership_status !== 'active'
          || (workScope === 'project' ? !workProjectViewerIds?.has(viewer.id) : workScope !== 'team')
        ) {
          continue;
        }
      }
      if (targetConversation) {
        if (!viewer) continue;
        if (viewer.username?.startsWith('agent:')) {
          if (!conversationRowAccess(db, targetConversation, b.userId)) continue;
        } else {
          const readable = targetParticipantIds!.has(b.userId)
            || targetObserverOwnerIds!.has(b.userId)
            || (targetConversation.type === 'group' && targetConversation.visibility === 'public');
          if (!readable || !canAccessSpace(viewer, targetConversation.space_id)) continue;
        }
      }
      eligibleBrowsers.push(b);
    }
    if (!eligibleBrowsers.length) return;
    const outbound = frame.data && frame.event_type !== "user.profile_updated"
      ? { ...frame, data: attachHumanAvatars(db, frame.data) }
      : frame;
    const hints = projectBroadcastNotificationHints(
      db,
      [...new Set(eligibleBrowsers.map(b => b.userId))],
      frame,
      { isNodeOnline: nodeId => this.isOnline(nodeId) },
    );
    for (const b of eligibleBrowsers) {
      const scoped = this.scopeFrameForRecipient(outbound, b.userId);
      const hint = hints.get(b.userId);
      this.write(b.socket, hint ? { ...scoped, notification_hint: hint } : scoped);
      b.cursor = Math.max(b.cursor, frame.event_id ?? 0);
    }
  }
  private scopeFrameForRecipient(frame: Row, recipientUserId: string): Row {
    let next = frame;
    if (
      next.event_type === "message.created"
      && next.data
      && typeof next.data.client_idempotency_key === "string"
      && next.data.sender_user_id !== recipientUserId
    ) {
      const { client_idempotency_key: _, ...rest } = next.data;
      next = { ...next, data: rest };
    }
    if (
      (next.event_type === "message.created" || next.event_type === "message.reconciled")
      && next.data?.system_notice
      && typeof next.data.system_notice === "object"
      && (next.data.system_notice as { kind?: unknown }).kind === "agent_processing_failed"
    ) {
      const projectedNotice = projectFailureNoticeForViewer(this.ctx.db, next.data.system_notice, recipientUserId);
      next = { ...next, data: { ...next.data, system_notice: projectedNotice } };
    }
    if (
      next.event_type === "agent.status_changed"
      && next.data
      && typeof next.data.agent_id === "string"
      && next.data.health
      && typeof next.data.health === "object"
    ) {
      const isOwner = isViewerAgentOwner(this.ctx.db, recipientUserId, next.data.agent_id);
      const rawHealth = next.data.health as { state?: string };
      const projectedHealth = projectAgentHealthForViewer(
        next.data.health,
        isOwner,
        { includeHealthy: rawHealth.state === 'healthy' },
      );
      next = { ...next, data: { ...next.data, health: projectedHealth } };
    }
    return next;
  }
  validBrowserSessionIds(sessionIds: string[]): Set<string> {
    if (!sessionIds.length) return new Set();
    return new Set(
      all(
        this.ctx.db,
        "SELECT s.session_id FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.session_id IN (SELECT value FROM json_each(?)) AND s.revoked=0 AND s.epoch=u.auth_epoch AND s.expires_at>? AND u.membership_status='active'",
        JSON.stringify(sessionIds),
        Math.floor(Date.now() / 1000),
      ).map(r => String(r.session_id)),
    );
  }
  browserValid(b: Pick<Browser, 'sessionId'>) {
    return this.validBrowserSessionIds([b.sessionId]).has(b.sessionId);
  }
  replay(b: Browser, cursor: number, contactsAtSync?: string) {
    const db = this.ctx.db;
    const top = one(db, "SELECT COALESCE(MAX(event_id),0) n FROM conversation_events")!.n;
    const user = qualifiedUser(db, b.userId);
    const heads = user && cursor < top ? all(db, `SELECT event_id, created_at FROM conversation_events
      WHERE conversation_id IN (SELECT value FROM json_each(?)) AND event_id>? AND event_id<=? LIMIT 2001`,
      JSON.stringify([...readableConversationIds(db, user)]), cursor, top) : [];
    // Check the bounded visible cut before loading or ordering any event bodies.
    const cutoff = new Date(Date.now() - 15 * 60000).toISOString();
    const expired = cursor > 0 && heads.some(e => e.created_at < cutoff);
    if (cursor > top || heads.length > 2000 || expired) {
      this.write(
        b.socket,
        userResync.frame(
          cursor > top ? 'cursor_ahead_of_event_store' : heads.length > 2000 ? 'gap_too_large' : 'replay_window_expired',
        ),
      );
    } else if (heads.length) {
      const rawEvents = all(
        db,
        "SELECT * FROM conversation_events WHERE event_id IN (SELECT value FROM json_each(?)) ORDER BY event_id",
        JSON.stringify(heads.map(e => e.event_id)),
      );
      const replayData = rawEvents.map(e => {
        const data = JSON.parse(e.payload_json);
        return {
          ...data,
          event_id: e.event_id,
          conversation_id: e.conversation_id,
          message_id: e.message_id ?? data.message_id,
          delivery_status: e.delivery_status,
          created_at: e.event_type === "message.reconciled" ? data.created_at : e.created_at,
        };
      });
      const hydratedData = attachHumanAvatars(db, replayData);
      const replayFrames: Row[] = rawEvents.map((e, index) => ({
        op: "event",
        event_type: e.event_type,
        event_id: e.event_id,
        conversation_id: e.conversation_id,
        data: hydratedData[index],
      }));
      const hints = projectReplayNotificationHints(db, b.userId, replayFrames, {
        isNodeOnline: nodeId => this.isOnline(nodeId),
      });
      for (let i = 0; i < replayFrames.length; i++) {
        const frame = this.scopeFrameForRecipient(replayFrames[i]!, b.userId);
        const hint = hints[i];
        this.write(b.socket, hint ? { ...frame, notification_hint: hint } : frame);
      }
    }
    b.cursor = top;
    b.ready = true;
    if (contactsAtSync && contactsAtSync !== contactsRevision(db)) {
      this.write(b.socket, {op:'event', event_type:'contacts.changed', data:{}});
    }
    // Presence is transient: close the gap between the browser's HTTP snapshot
    // and this subscription without adding status rows to the chat event cursor.
    if (!user || user.username.startsWith('agent:') || user.username.startsWith('shadow:') || user.username === 'system') return;
    const viewerOwnerId = user.owner_id;
    for (const node of all(db,
      "SELECT node_id,status,last_heartbeat_at,last_error FROM nodes WHERE owner_id=? AND revoked_at IS NULL", viewerOwnerId)) {
      this.write(b.socket, { op: "event", event_type: "node.status_changed", data: node });
    }
    this.sendAgentStatuses({kind:'replay', browser:b, viewer:user});
  }
  register(c: Connection, p: Row): Row {
    const db = this.ctx.db;
    if (p.node_id !== c.node_id || !this.valid(c)) fail(403, "node identity mismatch");
    if (!nodeRegistration.shape.agents.safeParse(p.agents).success)
      fail(400, "agents must be strings");
    if (!nodeRegistration.safeParse(p).success) fail(400,"invalid node registration");
    // A restored PA no longer belongs to this node; keep its ordinary Agents reconnectable.
    p={...p,agents:p.agents.filter((id:string)=>{
      if (one(db,"SELECT 1 FROM agent_deletions WHERE agent_id=? AND state='deleted'",id)) return false;
      const b=one(db,'SELECT owner_id,node_id FROM personal_agent_bindings WHERE agent_id=?',id);
      return !b || b.owner_id!==c.owner_id || b.node_id===c.node_id;
    })};
    for (const agent of p.agents) {
      const prior = one(db, "SELECT owner_id,node_id FROM agent_profiles WHERE agent_id=?", agent);
      if (prior && (prior.owner_id !== c.owner_id || prior.node_id !== c.node_id))
        fail(403, "agent identity conflict");
      const existing = one(db, "SELECT work_mode FROM agent_profiles WHERE agent_id=?", agent);
      if (
        p.agent_work_modes?.[agent] &&
        (!["single_thread", "global"].includes(p.agent_work_modes[agent]) ||
          (existing && existing.work_mode !== p.agent_work_modes[agent]))
      )
        fail(400, "work_mode is immutable");
      const reportedSkillMode = p.agent_skills_selection_modes?.[agent];
      const reportedSkills = p.agent_skills?.[agent];
      if (reportedSkillMode != null && reportedSkillMode !== "explicit_denylist")
        fail(400, "invalid skills_selection_mode");
      if (reportedSkillMode == null && Array.isArray(reportedSkills) && reportedSkills.length > 0)
        fail(400, "invalid skills_selection_mode");
      const seedConfig = p.agent_configurations?.[agent];
      if (seedConfig) {
        const seedMode = seedConfig.skills_selection_mode;
        const seedSkills = seedConfig.skills;
        if (seedMode != null && seedMode !== "explicit_denylist")
          fail(400, "invalid skills_selection_mode");
        if (seedMode == null && Array.isArray(seedSkills) && seedSkills.length > 0)
          fail(400, "invalid skills_selection_mode");
      }
    }
    if (p.credential_key_id || p.credential_public_key) {
      const enrolled = one(db, "SELECT * FROM node_credential_keys WHERE node_id=?", c.node_id);
      if (
        !enrolled ||
        enrolled.key_id !== p.credential_key_id ||
        enrolled.public_key !== p.credential_public_key
      )
        fail(403, "device_key_not_enrolled");
    }
    const old = this.nodes.get(c.node_id);
    if (old && old.socket !== c.socket) old.socket.close(1008, "connection replaced");
    c.managedWindows=p.release?.kind==='managed' && (p.release.platform==='win32-x64' || p.release.platform==='desktop-win32-x64');
    c.agent_lifecycle_v1=p.capabilities?.agent_lifecycle_v1===true;
    c.agent_deletion_v1=p.capabilities?.agent_deletion_v1===true;
    c.workEdgeRelay=p.capabilities?.work_edge_relay===true;
    this.nodes.set(c.node_id, c);
    if (old && old!==c) this.work.disconnect(old);
    db.prepare(
      `INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version,created_at) VALUES(?,?,?,'online',?,?,?,?) ON CONFLICT(node_id) DO UPDATE SET owner_id=excluded.owner_id,node_name=excluded.node_name,status='online',last_error=NULL,last_heartbeat_at=excluded.last_heartbeat_at,agent_count=excluded.agent_count,version=excluded.version,created_at=COALESCE(nodes.created_at,excluded.created_at)`,
    ).run(c.node_id, c.owner_id, p.node_name ?? c.node_id, now(), p.agents.length, p.version ?? "", now());
    this.ctx.updates?.register(c, p.release);
    const publishContacts = captureContactChanges(this.ctx, {nodeId:c.node_id});
    const nodeAgentIds = [...new Set([
      ...all(db, 'SELECT agent_id FROM agent_profiles WHERE node_id=?', c.node_id).map(profile => String(profile.agent_id)),
      ...p.agents,
    ])];
    const publishDynamicTitles = captureDynamicGroupTitles(this.ctx, { agentIds: nodeAgentIds });
    let withdrawals:ChatMessage[]=[];
    const scopeTransitions: Array<{ agentId: string; operationId: string; effects: ScopeTransitionEffects }> = [];
    transaction(db,()=>{
    const before=captureTaskContextAccess(db,{agentIds:all(db,'SELECT agent_id FROM agent_profiles WHERE node_id=?',c.node_id).map(profile=>profile.agent_id)});
    db.prepare(`UPDATE agent_profiles SET is_stale=1,staled_at=? WHERE node_id=? AND NOT EXISTS (
      SELECT 1 FROM agent_deletions d WHERE d.agent_id=agent_profiles.agent_id AND d.state!='deleted')`).run(
      now(),
      c.node_id,
    );
    for (const id of p.agents) {
      const existed = readAgentProfile(db, id);
      const hasConfigPayload = Boolean(p.agent_configurations?.[id]);
      const workMode = p.agent_work_modes?.[id]
        ?? (p.agent_configurations?.[id]?.work_mode === "global" ? "global" : "single_thread");
      db.prepare(
        `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,work_mode,skills_json,skills_selection_mode,tool_allowlist_json,created_at,updated_at,space_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(agent_id) DO UPDATE SET is_stale=0,staled_at=NULL,workspace_root=CASE WHEN ? THEN workspace_root ELSE COALESCE(excluded.workspace_root,workspace_root) END,updated_at=excluded.updated_at`,
      ).run(
        id,
        c.owner_id,
        c.node_id,
        id,
        p.agent_workspaces?.[id] ?? null,
        // Missing modes mean a node that predates global mode; it only runs
        // single_thread, so do not record its Agents as global.
        workMode,
        JSON.stringify(p.agent_skills?.[id] ?? []),
        p.agent_skills_selection_modes?.[id] ?? "explicit_denylist",
        JSON.stringify(p.agent_tool_allowlist?.[id] ?? []),
        now(),
        now(),
        defaultSpace(ownerAccount(db, c.owner_id)!),
        hasConfigPayload ? 1 : 0,
      );
      const advertised = p.agent_create_operations?.[id];
      const operation = advertised
        ? one(
            db,
            "SELECT * FROM agent_config_operations WHERE operation_id=? AND node_id=? AND agent_id=? AND operation_kind='create'",
            advertised,
            c.node_id,
            id,
          )
        : null;
      if (operation) {
        db.prepare(
          "UPDATE agent_profiles SET registration_seed=1,pending_create_operation_id=?,workspace_is_default=? WHERE agent_id=?",
        ).run(
          advertised,
          p.agent_workspace_is_default?.[id] === undefined
            ? null
            : Number(p.agent_workspace_is_default[id]),
          id,
        );
      }
      if (!existed && p.agent_configurations?.[id]) {
        const seed = canonicalAgentConfiguration({
          ...p.agent_configurations[id],
          agent_id: id,
          workspace_root: p.agent_workspaces?.[id] ?? p.agent_configurations[id].workspace_root,
          work_mode: workMode,
        });
        db.prepare(
          'UPDATE agent_profiles SET display_name=?,collaboration_scope=?,default_model=?,reasoning_effort=?,approval_mode=?,heartbeat_json=?,features_json=?,skills_json=?,skills_selection_mode=?,tool_allowlist_json=?,model_fallbacks_json=?,main_runtime=?,execution_mode=?,worker_policy_json=?,workspace_root=COALESCE(?,workspace_root) WHERE agent_id=?',
        ).run(
          seed.display_name,
          seed.collaboration_scope,
          seed.default_model,
          seed.reasoning_effort,
          seed.approval_mode,
          seed.heartbeat_json,
          JSON.stringify(seed.features),
          JSON.stringify(seed.skills ?? []),
          seed.skills_selection_mode ?? 'explicit_denylist',
          JSON.stringify(seed.tool_allowlist),
          JSON.stringify(seed.model_fallbacks),
          seed.main_runtime,
          seed.execution_mode ?? 'super',
          seed.worker_policy ? JSON.stringify(seed.worker_policy) : null,
          seed.workspace_root,
          id,
        );
      } else if (existed && !operation && p.agent_configurations?.[id]) {
        // Node local config.yaml is the authoritative source; converge IM's mirror on clean
        // reconnect while respecting active config operations and IM-owned fields.
        const currentProfile = readAgentProfile(db, id);
        if (currentProfile) {
          const incoming = {
            ...p.agent_configurations[id],
            ...(p.agent_workspaces?.[id] && !p.agent_configurations[id].workspace_root
              ? { workspace_root: p.agent_workspaces[id] }
              : {}),
          };
          const converged = convergeAgentProfileFromNode(db, currentProfile, incoming, {
            inTransaction: true,
            queueTaskNotice: message => this.ctx.messaging.queueTaskNotice(message),
          });
          if (converged.scopeEffects) {
            scopeTransitions.push({
              agentId: id,
              operationId: `register:${c.node_epoch}:${converged.profile.profile_version}`,
              effects: converged.scopeEffects,
            });
          }
        }
      }
      if(!c.agent_lifecycle_v1&&lifecycle(db,id).desired==='disabled')db.prepare("UPDATE agent_lifecycle SET observed='stop_unconfirmed',error_code='node_upgrade_required',error_detail='Update this node to confirm all managed execution has stopped' WHERE agent_id=?").run(id);
      this.ctx.messaging.agentUser(id);
    }
    const scopeHandled = new Set(scopeTransitions.map(transition => transition.agentId));
    withdrawals = revokeLostTaskContextAccess(
      db,
      before.filter(source => !scopeHandled.has(source.agent_id)),
      c.owner_id,
      m => this.ctx.messaging.queueTaskNotice(m),
    );
    });
    publishContacts();
    for (const transition of scopeTransitions) {
      publishCollaborationScopeTransitionEffects(this.ctx, transition.agentId, transition.operationId, transition.effects);
    }
    publishDynamicTitles();
    this.ctx.messaging.publishMessages(withdrawals);
    this.publishNodeStatus(c, "online", { last_heartbeat_at: now(), last_error: null });
    return {
      message_type: "node.register",
      relay_request_ids:1, work_sync_http:1, work_edge_relay:1,
      agent_lifecycle_v1:1, agent_lifecycles:p.agents.map((id:string)=>lifecycle(db,id)),
      ...(c.agent_deletion_v1 ? {agent_deletions:resumableAgentDeletions(this.ctx,c.node_id,c.owner_id,c.node_epoch)} : {}),
      im_user_url: this.ctx.publicUrl,
      node_id: c.node_id,
      node_epoch: c.node_epoch,
      gateway_access_token: c.token,
      owner_timezone: one(db, "SELECT timezone FROM users WHERE id=?", c.owner_id)?.timezone ?? null,
      personal_agents:all(db,"SELECT * FROM personal_agent_bindings WHERE owner_id=? AND node_id=? AND node_epoch=?",c.owner_id,c.node_id,c.node_epoch),
    };
  }
  private readonly taskWrites=new Map<string,Set<Promise<Row>>>();
  async handle(c:Connection,type:string,p:Row):Promise<Row> {
    const key=`${c.node_id}:${p.agent_id}`;
    // A timed-out client does not cancel its server-side write. Stop waits for that
    // outcome before its atomic pause, including PA-reviewed commits.
    if(type==='task.execution.pause')await Promise.allSettled([...(this.taskWrites.get(key)??[])]);
    const work=this.handleFrame(c,type,p);
    if(type==='pa.action.commit'||type==='task_graph.command'&&['create','apply','delete'].includes(p.action)) {
      const writes=this.taskWrites.get(key)??new Set<Promise<Row>>();this.taskWrites.set(key,writes);writes.add(work);
      void work.finally(()=>{writes.delete(work);if(!writes.size)this.taskWrites.delete(key);}).catch(()=>{});
    }
    const reply=await work;
    checkGatewayReply(type,imToNodeFrame(reply),p);
    return reply;
  }
  private async handleFrame(c: Connection, type: string, p: Row): Promise<Row> {
    const db = this.ctx.db,
      s = this.ctx.messaging;
    const ack = (extra: Row = {}) => ({
      type: "ack",
      payload: { message_type: type, request_id:p.request_id, ...extra },
    });
    if (type === "node.register") {
      const result = this.register(c, p);
      if (p.capabilities?.model_setup === true) {
        if (typeof p.model_revision === 'string' && p.model_revision) catalogReads(this.ctx).observeModelRevision(c, p.model_revision);
        setImmediate(() => {
          try {
            if (!this.ctx.db.isOpen) return;
            if (settingsConnection(this.ctx, { owner_id: c.owner_id, node_id: c.node_id }) === c) {
              void readNodeCreationCapabilities(this.ctx, c.node_id, c.owner_id).catch(() => {});
            }
          } catch { /* Server may have closed during test teardown. */ }
        });
      }
      return ack(result);
    }
    if (this.nodes.get(c.node_id) !== c || !this.valid(c) || p.node_id !== c.node_id)
      fail(403, "node_not_registered");
    c.lastSeen = Date.now();
    if (type==='agent.deletion.work') {
      if (!c.agent_deletion_v1) fail(409,'node_upgrade_required');
      const operation=requireDeletionOperation(this.ctx,c,p);
      if (operation.state==='deleted') return ack();
      await registerWorkRedactions(this.ctx,c,{agent_id:operation.agent_id,operation_id:operation.operation_id},p.manifest);
      return ack();
    }
    if (type==='agent.deletion.report') {
      if (!c.agent_deletion_v1) fail(409,'node_upgrade_required');
      reportAgentDeletion(this.ctx,requireDeletionOperation(this.ctx,c,p),p);
      return ack();
    }
    if(type==='agent.lifecycle.report') {
      this.requireAgent(c,p.agent_id);
      if(!c.agent_lifecycle_v1)fail(409,'node_upgrade_required');
      new AgentLifecycles(this.ctx).report(p.agent_id,p);return ack();
    }
    if(type==='task.execution.frozen_schedules') {
      this.requireAgent(c,p.agent_id);
      return ack({schedule_ids:all(db,'SELECT schedule_id FROM task_lifecycle_schedules WHERE agent_id=?',p.agent_id).map(row=>row.schedule_id)});
    }
    const effect=type==='agent.message'||type==='agent.config.boundary'||type==='pa.agent.creation'&&p.action==='create'||type==='pa.agent.management'&&['update','update_role','set_enabled','reconnect'].includes(p.action)||type==='pa.node.management'&&['rename','refresh_workers','update_runtime_settings','upsert_acp_worker','delete_acp_worker'].includes(p.action)||type==='task_graph.command'&&['create','apply','delete'].includes(p.action)||['pa.source.admit','pa.incident.report','pa.action.prepare','pa.action.review-result','pa.action.commit','credential.request.create','credential.request.clear_fence','credential.request.resume_check'].includes(type);
    if(effect) {
      const agentId=type==='agent.message'?String(p.from_session_id??'').replace(/^agent:/,'').split('|tool_call:')[0]:p.agent_id;
      this.requireAgent(c,agentId);requireLifecycle(db,agentId,p.lifecycle_revision);
    }
    if (type==='node.work.progress') {
      this.requireAgent(c,p.agent_id);
      this.work.live.receive(c,p.agent_id,p.progress);
      return ack();
    }
    if (type === 'node.capabilities.changed') {
      const catalogs = catalogReads(this.ctx);
      if (typeof p.agent_id === 'string' && p.agent_id) {
        const agentRow = one(this.ctx.db, 'SELECT workspace_root FROM agent_profiles WHERE owner_id=? AND node_id=? AND agent_id=?', c.owner_id, c.node_id, p.agent_id);
        catalogs.invalidateAgentScope(c.node_id, p.agent_id, typeof agentRow?.workspace_root === 'string' ? agentRow.workspace_root : null);
        return ack();
      }
      if (typeof p.model_revision === 'string' && p.model_revision) catalogs.observeModelRevision(c, p.model_revision);
      else catalogs.invalidateNode(c.node_id);
      const hasAgents = Boolean(one(this.ctx.db, 'SELECT 1 AS present FROM agent_profiles WHERE owner_id=? AND node_id=? LIMIT 1', c.owner_id, c.node_id));
      if (!hasAgents) {
        setImmediate(() => {
          try {
            if (!this.ctx.db.isOpen) return;
            if (settingsConnection(this.ctx, { owner_id: c.owner_id, node_id: c.node_id }) === c) {
              void readNodeCreationCapabilities(this.ctx, c.node_id, c.owner_id).catch(() => {});
            }
          } catch { /* Server may have closed during test teardown. */ }
        });
      }
      return ack();
    }
    if (this.rpc.accept(c, type, p)) return ack({request_id:p.request_id});
    if (type.startsWith("pa.")) {
      try { return {type:`${type}.result`,payload:{request_id:p.request_id,ok:true,result:await this.ctx.personal!.handle(c,type,p)}}; }
      catch(error) {
        const e=error as any;
        const structured = isRecord(e.detail) && typeof e.detail.code === 'string'
          ? { ...e.detail, message: typeof e.detail.message === 'string' ? e.detail.message : e.message }
          : { code: typeof e.detail === 'string' ? e.detail : 'personal_operation_failed', message: e.message };
        return {type:`${type}.result`,payload:{request_id:p.request_id,ok:false,error:structured}};
      }
    }
    if ([
      'credential.request.create',
      'credential.request.clear_fence',
      'credential.request.resume_check',
      'credential.wakeups.read',
      'credential.wakeups.ack',
    ].includes(type)) {
      try {
        this.requireAgent(c, p.agent_id);
        const svc = this.ctx.credentialRequests!;
        const result =
          type === 'credential.request.create' ? svc.create(c, p)
          : type === 'credential.request.clear_fence' ? svc.clearFence(c, p)
          : type === 'credential.request.resume_check' ? svc.resumeCheck(c, p)
          : type === 'credential.wakeups.read' ? svc.readWakeups(c, p)
          : type === 'credential.wakeups.ack' ? svc.ackWakeups(c, p)
          : fail(400, 'unsupported_credential_operation');
        return { type: `${type}.result`, payload: { request_id: p.request_id, ok: true, result } };
      } catch (error) {
        const e = error as any;
        const structured = isRecord(e.detail) && typeof e.detail.code === 'string'
          ? { ...e.detail, message: typeof e.detail.message === 'string' ? e.detail.message : e.message }
          : { code: typeof e.detail === 'string' ? e.detail : 'credential_operation_failed', message: e.message };
        return { type: `${type}.result`, payload: { request_id: p.request_id, ok: false, error: structured } };
      }
    }
    if (type === "node.heartbeat") {
      const nextStatus = p.status ?? "online";
      const prevNode = one(db, "SELECT status FROM nodes WHERE node_id=?", c.node_id);
      db.prepare(
        "UPDATE nodes SET status=?,last_heartbeat_at=?,last_error=?,agent_count=COALESCE(?,agent_count) WHERE node_id=?",
      ).run(nextStatus, now(), p.last_error ?? null, p.agent_count ?? null, c.node_id);
      if (prevNode && prevNode.status !== nextStatus) {
        this.publishNodeStatus(c, nextStatus, { last_error: p.last_error ?? null });
      }
      // Pending observations survive transient review failures. Existing heartbeats retry them without a new user message.
      if(nextStatus==='online') {
        if (p.signature_roles) void this.signatures.observe(c,p.signature_roles).catch(()=>{});
        this.ctx.personal?.retryObservations(c);
        this.ctx.credentialRequests?.retryWakeups(c);
      }
      // A durable Node receipt may outlive a failed IM commit on this same connection.
      if (c.agent_deletion_v1) {
        for (const intent of resumableAgentDeletions(this.ctx,c.node_id,c.owner_id,c.node_epoch))
          this.send(c.node_id,{type:'agent.deletion.apply',payload:intent});
      }
      return ack({ node_id: c.node_id });
    }
    if (type === "agent.work.append")
      return {
        type: "agent.work.ack",
        payload: this.work.append(c.node_id, p, false, c),
      };
    if(type==='task.context.sync') {
      this.requireAgent(c,p.agent_id);
      const binding=one(db,'SELECT 1 FROM personal_agent_bindings WHERE agent_id=?',p.agent_id)?this.ctx.personal!.authority(c,{agent_id:p.agent_id}):undefined;
      const result=this.ctx.messaging.syncTaskContext(p.agent_id,p.after??0,p.through,p.limit,binding?id=>this.ctx.personal!.sourceAllowed(binding,id):undefined,p.pending??[]);
      return {type:'task.context.sync.result',payload:{request_id:p.request_id,ok:true,result}};
    }
    if(['task.execution.snapshot','task.execution.pause','task.execution.expire_waiting'].includes(type)) {
      try {
        const agent=this.requireAgent(c,p.agent_id);
        const actor={kind:'agent' as const,id:p.agent_id,node_id:c.node_id};
        if(type==='task.execution.expire_waiting') {
          const allowLogicalClock = process.env.IM_PUBLIC_MODE !== '1' && process.env.NANO_E2E_LOGICAL_CLOCK === '1';
          const effectiveNowIso = this.ctx.now
            ? new Date(this.ctx.now()).toISOString()
            : allowLogicalClock && typeof p.now_iso === 'string' && Number.isFinite(Date.parse(p.now_iso))
              ? p.now_iso
              : new Date().toISOString();
          const personal = one(db, "SELECT conversation_id FROM personal_agent_bindings WHERE agent_id=?", p.agent_id);
          const result = this.tasks.expireDueEventCues(actor, effectiveNowIso, personal ? String(personal.conversation_id) : undefined);
          return {type:`${type}.result`,payload:{request_id:p.request_id,ok:true,result}};
        }
        if(type==='task.execution.pause'&&!p.work_stop&&typeof p.control_message_id!=='string')throw new TaskGraphError('invalid_human_control','Missing original stop input');
        const binding=one(db,'SELECT 1 FROM personal_agent_bindings WHERE agent_id=?',p.agent_id)?this.ctx.personal!.authority(c,{agent_id:p.agent_id}):undefined;
        const policy=binding?{ownerUserId:binding.owner_user_id,sourceAllowed:(id:string)=>this.ctx.personal!.sourceAllowed(binding,id)}:undefined;
        let result;
        if(type==='task.execution.snapshot')result=this.tasks.executionSnapshot(actor,p.conversation_id,policy);
        else if(p.work_stop) {
          const {operation_id,target,claimed}=p.work_stop;
          requireLifecycle(db,p.agent_id,p.lifecycle_revision);
          const intent=one(db,`SELECT * FROM agent_work_stops WHERE operation_id=? AND node_id=?
            AND owner_id=? AND agent_id=? AND lifecycle_revision=?`,operation_id,c.node_id,c.owner_id,p.agent_id,p.lifecycle_revision);
          const user=intent&&this.ctx.identity.user(intent.actor_user_id);
          if(!intent||!user||user.owner_id!==agent.owner_id||agent.work_mode!=='global'||!canViewAgentWork(db,user,agent)||
              !isDeepStrictEqual(JSON.parse(intent.target_json),target)||target.node_epoch!==c.node_epoch||
              claimed!==true||p.conversation_id!==undefined||p.control_message_id!==undefined||
              (intent.result_json&&JSON.parse(intent.result_json).status!=='stopped'))
            throw new TaskGraphError('invalid_human_control','Missing authenticated Work stop');
          result=this.tasks.pauseExecution(actor,undefined,'work-stop:'+operation_id,policy,{workStopUserId:user.id});
        } else {
          if(p.request_key?.startsWith('work-stop:'))throw new TaskGraphError('invalid_human_control','Reserved Work operation');
          result=this.tasks.pauseExecution(actor,p.conversation_id,p.request_key,policy,{messageId:p.control_message_id,nodeId:c.node_id});
        }
        return {type:`${type}.result`,payload:{request_id:p.request_id,ok:true,result}};
      } catch(error) {return {type:`${type}.result`,payload:{request_id:p.request_id,ok:false,error:error instanceof TaskGraphError?error.asDict():{code:'source_unavailable',message:String(error)}}};}
    }
    if (type === "task_graph.command") {
      try {
        const personal=one(db,"SELECT conversation_id FROM personal_agent_bindings WHERE agent_id=?",p.agent_id);
        if(personal && ["create","apply","delete"].includes(p.action)) {
          const destination=p.action==='create'?p.args?.conversation_id:one(db,"SELECT conversation_id FROM task_graphs WHERE graph_id=?",p.args?.graph_id??"")?.conversation_id;
          if(destination!==personal.conversation_id)throw new TaskGraphError("personal_reviewed_delivery_required","Shared task changes require reviewed delivery");
        }
        if (!p.request_id)
          throw new TaskGraphError(
            "invalid_arguments",
            "request_id required",
          );
        if(personal && ['get','list','activity','focus','nodes'].includes(p.action)) {
          const pa=this.ctx.personal!,binding=pa.authority(c,{agent_id:p.agent_id});
          return {type:'task_graph.result',payload:{request_id:p.request_id,ok:true,result:this.tasks.readPersonal(
            {kind:'agent',id:p.agent_id,node_id:c.node_id},binding.owner_user_id,p.action,p.args??{},id=>pa.sourceAllowed(binding,id))}};
        }
        return {
          type: "task_graph.result",
          payload: {
            request_id: p.request_id,
            ok: true,
            result: await this.tasks.executeChecked(
              {
                kind: "agent",
                id: p.agent_id,
                node_id: c.node_id,
                source_message_id: p.source_message_id,
                lifecycle_revision:p.lifecycle_revision,
              },
              p.action,
              p.args ?? {},
            ),
          },
        };
      } catch (e) {
        return {
          type: "task_graph.result",
          payload: {
            request_id: p.request_id,
            ok: false,
            error:
              e instanceof TaskGraphError
                ? e.asDict()
                : {
                    code: "source_unavailable",
                    message: "Task storage is temporarily unavailable",
                  },
          },
        };
      }
    }
    if (type === "conversation.query") {
      try {
        return {
          type: "conversation.query.result",
          payload: {
            request_id: p.request_id,
            ok: true,
            result: this.work.query(c, p),
          },
        };
      } catch (e) {
        return {
          type: "conversation.query.result",
          payload: {
            request_id: p.request_id,
            ok: false,
            error: (e as Error).message,
          },
        };
      }
    }
    if (type.startsWith("channel.") || type === "channels.bootstrap") {
      if (!this.channelHandler) fail(400, "channel control unavailable");
      return this.channelHandler(type, p);
    }
    if (
      type === "event_source.reconcile.result" ||
      type === "event_source.status" ||
      type === "event.delivery.ack" ||
      type === "event.recent_report" ||
      type === "event_source.proposal.create"
    ) {
      if (!this.eventSourceHandler) fail(400, "event source control unavailable");
      return this.eventSourceHandler(c, type, p);
    }
    if (type === "node.delivery_receipt") {
      if (typeof p.external_source_message_id === "string") {
        if (!receiptStatus.safeParse(p.delivery_status).success) fail(400,'invalid_delivery_status');
        const targetAgent = this.requireAgent(c, String(p.agent_id ?? ""));
        const m = one(
          db,
          `SELECT m.id, m.conversation_id FROM messages m
           JOIN conversations conv ON conv.id=m.conversation_id
           WHERE m.id=? AND conv.config_agent_id=? AND conv.external_source IS NOT NULL`,
          p.external_source_message_id,
          targetAgent.agent_id,
        );
        if (!m) fail(404, "external source message not found");
        s.access({ ...c, kind: "gateway" }, m.conversation_id, targetAgent.agent_id);
        if (['sent','read'].includes(String(p.delivery_status))) {
          const tracked = one(
            db,
            `SELECT 1 FROM message_receipts r JOIN users u ON u.id=r.recipient_id
             WHERE r.message_id=? AND u.username=?`,
            m.id,
            `agent:${targetAgent.agent_id}`,
          );
          if (tracked) {
            const stage = p.delivery_status === 'read' ? 2 : 1;
            if (db.prepare(`
              UPDATE message_receipts SET status=?
              WHERE message_id=? AND recipient_id=(SELECT id FROM users WHERE username=?) AND status<?
            `).run(stage, m.id, `agent:${targetAgent.agent_id}`, stage).changes) {
              s.event(m.conversation_id, null, 'message.receipts_changed', {});
            }
          }
        }
        return ack({ external_source_message_id: m.id });
      }
      const relay = one(
        db,
        "SELECT * FROM relay_tasks WHERE relay_task_id=? AND target_node_id=?",
        p.relay_task_id,
        c.node_id,
      );
      if (!relay) fail(404, "relay task not found");
      const input = JSON.parse(relay.payload_json);
      const targetAgent = this.requireAgent(c, input.agent_id);
      if (!one(db, "SELECT 1 FROM conversations WHERE id=?", relay.conversation_id) || !agentAvailable(db, targetAgent)) {
        fail(404, "conversation_id not found");
      }
      if (p.delivery_status==='skipped') {
        transaction(db,()=>cancelChatRelay(db,relay,targetAgent.agent_id,true));
        s.delivery.receipt(c.node_id,p.relay_task_id);
        return ack({relay_task_id:p.relay_task_id});
      }
      if (!receiptStatus.safeParse(p.delivery_status).success) fail(400,'invalid_delivery_status');
      const scopeCancelled=relay.status==='cancelled' && relay.receipt_detail==='collaboration_scope' && relay.receipt_status!=='skipped';
      if (input.metadata?.agent_receipt && (relay.status !== 'cancelled'||scopeCancelled) && ['sent','read'].includes(p.delivery_status)) {
        const stage = p.delivery_status === 'read' ? 2 : 1;
        // The model may already have seen a batch whose ACK crossed the edit in flight.
        if (db.prepare(`
          INSERT INTO message_receipts(message_id,recipient_id,status) SELECT ?,id,? FROM users WHERE username=?
          ON CONFLICT(message_id,recipient_id) DO UPDATE SET status=excluded.status WHERE message_receipts.status<excluded.status
        `).run(relay.message_id,stage,'agent:'+targetAgent.agent_id).changes)
          // A receipt refreshes the chat without changing the message version used by frozen reads.
          s.event(relay.conversation_id,null,'message.receipts_changed',{});
      }
      if (p.delivery_status === 'read') return ack({relay_task_id:p.relay_task_id});
      if (relay.status === 'completed' || relay.status === 'failed' || relay.receipt_status === p.delivery_status || (relay.receipt_status==='sent' && p.delivery_status==='accepted')) return ack({relay_task_id:p.relay_task_id});
      if (relay.status === "cancelled") return ack({relay_task_id:p.relay_task_id});
      const occurredAt = typeof p.occurred_at === 'string' ? p.occurred_at : undefined;
      // Receipt events are shared with the conversation. Only the viewer-specific notice carries the error.
      const receiptEvent = { relay_task_id: p.relay_task_id };
      const detail = typeof p.detail === 'string' && p.detail.trim() ? p.detail
        : typeof p.error_code === 'string' && p.error_code.trim() ? p.error_code : null;
      const isInterruptedReceipt =
        p.delivery_status === 'failed'
        && (p.error_code === 'cancelled' || p.error_code === 'aborted' || p.error_code === 'interrupted');
      const retryNoticeRow = one(
        db,
        'SELECT * FROM agent_failure_notices WHERE active_retry_relay_id=?',
        p.relay_task_id,
      );
      if (retryNoticeRow && (p.delivery_status === 'completed' || p.delivery_status === 'failed')) {
        const ts = now();
        let healthBroadcast: AgentHealthSummary | null = null;
        let reconciledEventId: number | null = null;
        let updatedNoticeMsg: ChatMessage | null = null;
        transaction(db, () => {
          db.prepare(
            "UPDATE relay_tasks SET status=?,receipt_status=?,receipt_detail=?,updated_at=? WHERE relay_task_id=?",
          ).run(p.delivery_status, p.delivery_status, isInterruptedReceipt ? String(p.error_code) : (p.detail ?? null), ts, p.relay_task_id);
          const existingNoticeMsg = s.records.conversationMessage(String(retryNoticeRow.conversation_id), String(retryNoticeRow.notice_message_id));
          const existingNotice = (existingNoticeMsg.system_notice ?? {}) as Record<string, unknown>;
          if (p.delivery_status === 'completed') {
            const nextNotice = { ...existingNotice, retry_state: 'recovered' };
            db.prepare('UPDATE messages SET system_notice_json=? WHERE id=?')
              .run(JSON.stringify(nextNotice), retryNoticeRow.notice_message_id);
            db.prepare('UPDATE agent_failure_notices SET active_retry_relay_id=NULL,updated_at=? WHERE notice_message_id=?')
              .run(ts, retryNoticeRow.notice_message_id);
            const hr = upsertAgentHealth(db, { agent_id: String(targetAgent.agent_id), state: 'healthy', occurred_at: occurredAt });
            if (hr.changed) healthBroadcast = hr.record;
          } else if (isInterruptedReceipt) {
            // /stop during a retry turn must NOT degrade agent_health or overwrite the original failure cause.
            const nextNotice = { ...existingNotice, retry_state: 'failed', retry_interrupted: true };
            db.prepare('UPDATE messages SET system_notice_json=? WHERE id=?')
              .run(JSON.stringify(nextNotice), retryNoticeRow.notice_message_id);
            db.prepare('UPDATE agent_failure_notices SET active_retry_relay_id=NULL,updated_at=? WHERE notice_message_id=?')
              .run(ts, retryNoticeRow.notice_message_id);
          } else {
            const classified = classifyAgentFailure({
              code: typeof p.error_code === 'string' ? p.error_code : undefined,
              message: typeof p.detail === 'string' ? p.detail : undefined,
              model: typeof p.failed_model === 'string' ? p.failed_model : undefined,
            });
            const category = (typeof p.failure_category === 'string' ? p.failure_category : classified.category) as AgentFailureCategory;
            const failedModel = typeof p.failed_model === 'string' && p.failed_model.trim() ? p.failed_model.trim() : (classified.model ?? null);
            const turnId = typeof p.turn_id === 'string' && p.turn_id.trim() ? p.turn_id.trim() : null;
            const hr = p.error_code === 'retry_not_read' ? undefined : upsertAgentHealth(db, {
              agent_id: String(targetAgent.agent_id),
              state: 'degraded',
              failure_category: category,
              failed_model: failedModel,
              turn_id: turnId,
              detail,
              occurred_at: occurredAt,
            });
            if (hr?.changed) healthBroadcast = hr.record;
            const nextNotice = {
              ...existingNotice,
              failure_category: category,
              failed_model: failedModel,
              turn_id: turnId,
              detail,
              failed_at: ts,
              retry_state: 'failed',
            };
            const safeContent = desensitizedFailureNoticeContent(String(targetAgent.display_name ?? targetAgent.agent_id), category);
            db.prepare('UPDATE messages SET content=?,system_notice_json=? WHERE id=?')
              .run(safeContent, JSON.stringify(nextNotice), retryNoticeRow.notice_message_id);
            syncMessageFts(db, String(retryNoticeRow.notice_message_id));
            db.prepare('UPDATE agent_failure_notices SET active_retry_relay_id=NULL,updated_at=? WHERE notice_message_id=?')
              .run(ts, retryNoticeRow.notice_message_id);
          }
          updatedNoticeMsg = s.message(String(retryNoticeRow.notice_message_id));
          const ev = s.records.event(
            String(retryNoticeRow.conversation_id),
            String(retryNoticeRow.notice_message_id),
            'message.reconciled',
            { ...updatedNoticeMsg, message_id: retryNoticeRow.notice_message_id },
            'completed',
            false,
          );
          reconciledEventId = ev.event_id;
          reconcileMessageDeliveryStatus(db, relay.message_id);
        });
        if (healthBroadcast) {
          this.publishAgentHealth(String(targetAgent.agent_id), String(targetAgent.node_id), healthBroadcast);
        }
        if (reconciledEventId !== null && updatedNoticeMsg) {
          const msg = updatedNoticeMsg as ChatMessage;
          this.broadcast('conversation-readers', {
            op: 'event',
            event_id: reconciledEventId,
            conversation_id: msg.conversation_id,
            message_id: msg.id,
            event_type: 'message.reconciled',
            delivery_status: msg.delivery_status,
            created_at: msg.created_at,
            data: { ...msg, message_id: msg.id, event_id: reconciledEventId },
          });
        }
        s.event(relay.conversation_id, relay.message_id, 'relay.delivery_receipt', receiptEvent, p.delivery_status);
        s.delivery.receipt(c.node_id, p.relay_task_id);
        return ack({ relay_task_id: p.relay_task_id });
      }
      if (targetAgent.work_mode === 'global' && p.delivery_status === 'failed' && !isInterruptedReceipt) {
        const ts = now();
        const classified = classifyAgentFailure({
          code: typeof p.error_code === 'string' ? p.error_code : undefined,
          message: typeof p.detail === 'string' ? p.detail : undefined,
          model: typeof p.failed_model === 'string' ? p.failed_model : undefined,
        });
        const category = (typeof p.failure_category === 'string' ? p.failure_category : classified.category) as AgentFailureCategory;
        const failedModel = typeof p.failed_model === 'string' && p.failed_model.trim() ? p.failed_model.trim() : (classified.model ?? null);
        const turnId = typeof p.turn_id === 'string' && p.turn_id.trim() ? p.turn_id.trim() : null;

        let healthRecord: AgentHealthSummary | null = null;
        let createdNotice: ChatMessage | null = null;
        let reconciledNoticeMsg: ChatMessage | null = null;
        let reconciledEventId: number | null = null;
        let bounceAgentProfile: Row | null = null;
        let bounceNoticeMsg: ChatMessage | null = null;
        let bounceSourceMessageId: string | undefined;

        transaction(db, () => {
          db.prepare(
            "UPDATE relay_tasks SET status=?,receipt_status=?,receipt_detail=?,updated_at=? WHERE relay_task_id=?",
          ).run(p.delivery_status, p.delivery_status, detail ?? category, ts, p.relay_task_id);
          const hr = upsertAgentHealth(db, {
            agent_id: String(targetAgent.agent_id),
            state: 'degraded',
            failure_category: category,
            failed_model: failedModel,
            turn_id: turnId,
            detail,
            occurred_at: occurredAt,
          });
          if (hr.changed) healthRecord = hr.record;
          const existing = one(db, 'SELECT * FROM agent_failure_notices WHERE relay_task_id=?', p.relay_task_id);
          if (!existing) {
            const sourceMsg = one(
              db,
              'SELECT rowid, id, conversation_id, sender_user_id, sender_type, thread_root_id, created_at, system_notice_json FROM messages WHERE id=?',
              relay.message_id,
            );
            // Rule 1: silence unaddressed passive group messages, PA observer relays, context_only, and failure_bounce itself.
            if (isRelayAddressedToAgent(input, sourceMsg)) {
              const threadRootId = sourceMsg?.thread_root_id ? String(sourceMsg.thread_root_id) : '';
              const isCurrentlyDegraded = hr.record.state === 'degraded';
              // Healthy epochs are even (0, 2, 4...); degraded epochs are odd (1, 3, 5...).
              // Mapping a post-recovery healthy epoch E back to max(0, E - 1) coalesces late receipts
              // into the just-ended degraded epoch (or 0 before any degradation) without colliding with
              // the next future degraded epoch (E + 1).
              const noticeEpoch = isCurrentlyDegraded
                ? hr.record.health_epoch
                : Math.max(0, hr.record.health_epoch - 1);
              const senderUsername = sourceMsg
                ? one(db, 'SELECT username FROM users WHERE id=?', sourceMsg.sender_user_id)?.username
                : undefined;
              const senderAgentId = typeof senderUsername === 'string' && senderUsername.startsWith('agent:')
                ? senderUsername.slice(6)
                : null;
              const isAgentAuthored = sourceMsg?.sender_type === 'agent';
              const notifyAgentId = isAgentAuthored && senderAgentId && senderAgentId !== targetAgent.agent_id
                ? senderAgentId
                : null;
              const displayName = String(targetAgent.display_name ?? targetAgent.agent_id);

              const claimBounceForNotice = (noticeMessageId: string, noticeMsgForBounce: ChatMessage | null, overrideSourceId?: string) => {
                if (
                  notifyAgentId
                  && isCurrentlyDegraded
                  && recordBounceIfAllowed(db, {
                    conversationId: String(relay.conversation_id),
                    failedAgentId: String(targetAgent.agent_id),
                    notifyAgentId,
                    healthEpoch: hr.record.health_epoch,
                    noticeMessageId,
                  })
                ) {
                  bounceAgentProfile = one(
                    db,
                    'SELECT * FROM agent_profiles WHERE agent_id=? AND is_stale=0',
                    notifyAgentId,
                  ) ?? null;
                  bounceNoticeMsg = noticeMsgForBounce ?? s.message(noticeMessageId);
                  bounceSourceMessageId = overrideSourceId;
                }
              };

              // Rule 2: coalesce multiple addressed relays settled in the same failed turn within the same scope.
              const existingTurnNotice = turnId
                ? one(
                    db,
                    `SELECT * FROM agent_failure_notices
                     WHERE conversation_id=? AND thread_root_id=? AND failed_agent_id=? AND health_epoch=? AND turn_id=?
                     LIMIT 1`,
                    relay.conversation_id,
                    threadRootId,
                    targetAgent.agent_id,
                    noticeEpoch,
                    turnId,
                  )
                : undefined;

              if (existingTurnNotice) {
                const existingNoticeMsg = s.records.conversationMessage(
                  String(existingTurnNotice.conversation_id),
                  String(existingTurnNotice.notice_message_id),
                );
                const existingNotice = (existingNoticeMsg.system_notice ?? {}) as Record<string, unknown>;
                const existingSource = one(
                  db,
                  'SELECT rowid, id, sender_type, created_at FROM messages WHERE id=?',
                  existingTurnNotice.source_message_id,
                );
                if (
                  existingNotice.retry_state === 'failed'
                  && existingTurnNotice.active_retry_relay_id === null
                  && Number(existingTurnNotice.retry_count ?? 0) === 0
                  && shouldAdvanceCoalescedAnchor(existingSource, sourceMsg)
                ) {
                  const safeContent = desensitizedFailureNoticeContent(displayName, category);
                  const nextNotice = {
                    ...existingNotice,
                    source_message_id: String(relay.message_id),
                    relay_task_id: String(p.relay_task_id),
                    failure_category: category,
                    failed_model: failedModel,
                    detail,
                    failed_at: ts,
                    notify_agent_id: notifyAgentId ?? existingNotice.notify_agent_id ?? null,
                  };
                  db.prepare(
                    'UPDATE agent_failure_notices SET relay_task_id=?, source_message_id=?, updated_at=? WHERE notice_message_id=?',
                  ).run(p.relay_task_id, relay.message_id, ts, existingTurnNotice.notice_message_id);
                  db.prepare('UPDATE messages SET content=?, system_notice_json=? WHERE id=?')
                    .run(safeContent, JSON.stringify(nextNotice), existingTurnNotice.notice_message_id);
                  syncMessageFts(db, String(existingTurnNotice.notice_message_id));
                  reconciledNoticeMsg = s.message(String(existingTurnNotice.notice_message_id));
                  const ev = s.records.event(
                    String(existingTurnNotice.conversation_id),
                    String(existingTurnNotice.notice_message_id),
                    'message.reconciled',
                    { ...reconciledNoticeMsg, message_id: existingTurnNotice.notice_message_id },
                    'completed',
                    false,
                  );
                  reconciledEventId = ev.event_id;
                }
                claimBounceForNotice(
                  String(existingTurnNotice.notice_message_id),
                  reconciledNoticeMsg,
                  String(relay.message_id),
                );
              } else {
                // Rule 3: cap Agent-authored public notices to at most 1 per (conversation_id, failed_agent_id, health_epoch).
                const existingEpochNotice = isAgentAuthored
                  ? one(
                      db,
                      `SELECT * FROM agent_failure_notices
                       WHERE conversation_id=? AND failed_agent_id=? AND health_epoch=?
                       LIMIT 1`,
                      relay.conversation_id,
                      targetAgent.agent_id,
                      noticeEpoch,
                    )
                  : undefined;

                if (existingEpochNotice) {
                  claimBounceForNotice(
                    String(existingEpochNotice.notice_message_id),
                    null,
                    String(relay.message_id),
                  );
                } else {
                  // Rule 4 (human explicit addressing) or first Agent-authored notice in this health_epoch.
                  const noticePayload = {
                    kind: 'agent_processing_failed' as const,
                    agent_id: String(targetAgent.agent_id),
                    agent_display_name: displayName,
                    source_message_id: String(relay.message_id),
                    relay_task_id: String(p.relay_task_id),
                    failure_category: category,
                    failed_model: failedModel,
                    turn_id: turnId,
                    failed_at: ts,
                    retry_state: 'failed' as const,
                    retry_count: 0,
                    detail,
                    notify_agent_id: notifyAgentId,
                  };
                  const safeContent = desensitizedFailureNoticeContent(displayName, category);
                  const systemUserId = s.agentUser(String(targetAgent.agent_id)).id;
                  createdNotice = s.insertMessage(
                    relay.conversation_id,
                    systemUserId,
                    'system',
                    safeContent,
                    [],
                    `agent-failure-notice:${p.relay_task_id}`,
                    'completed',
                    {
                      system_notice: noticePayload,
                      thread_root_id: sourceMsg?.thread_root_id ?? undefined,
                      publish: false,
                    },
                  );
                  db.prepare(
                    `INSERT INTO agent_failure_notices(
                       relay_task_id,notice_message_id,conversation_id,source_message_id,failed_agent_id,
                       thread_root_id,turn_id,health_epoch,retry_count,active_retry_relay_id,created_at,updated_at
                     )
                     VALUES(?,?,?,?,?,?,?,?,0,NULL,?,?)`,
                  ).run(
                    p.relay_task_id,
                    createdNotice.id,
                    relay.conversation_id,
                    relay.message_id,
                    targetAgent.agent_id,
                    threadRootId,
                    turnId,
                    noticeEpoch,
                    ts,
                    ts,
                  );
                  claimBounceForNotice(createdNotice.id, createdNotice);
                }
              }
            }
          }
          reconcileMessageDeliveryStatus(db, relay.message_id);
        });

        if (healthRecord) {
          this.publishAgentHealth(String(targetAgent.agent_id), String(targetAgent.node_id), healthRecord);
        }
        if (createdNotice) {
          s.publishMessages([createdNotice], { deferDelivery: true });
        }
        if (reconciledEventId !== null && reconciledNoticeMsg) {
          const msg = reconciledNoticeMsg as ChatMessage;
          this.broadcast('conversation-readers', {
            op: 'event',
            event_id: reconciledEventId,
            conversation_id: msg.conversation_id,
            message_id: msg.id,
            event_type: 'message.reconciled',
            delivery_status: msg.delivery_status,
            created_at: msg.created_at,
            data: { ...msg, message_id: msg.id, event_id: reconciledEventId },
          });
        }
        if (bounceAgentProfile && bounceNoticeMsg) {
          s.dispatchMessageRelays(bounceNoticeMsg, {
            agents: [bounceAgentProfile],
            keyPrefix: 'failure-bounce',
            failureBounceTargetAgentId: String((bounceAgentProfile as Row).agent_id),
            ...(bounceSourceMessageId ? { bounceSourceMessageId } : {}),
          });
        }
        s.event(
          relay.conversation_id,
          relay.message_id,
          "relay.delivery_receipt",
          receiptEvent,
          p.delivery_status,
        );
        s.delivery.receipt(c.node_id, p.relay_task_id);
        return ack({ relay_task_id: p.relay_task_id });
      }
      db.prepare(
        "UPDATE relay_tasks SET status=?,receipt_status=?,receipt_detail=?,updated_at=? WHERE relay_task_id=?",
      ).run(p.delivery_status, p.delivery_status, isInterruptedReceipt ? String(p.error_code) : (p.detail ?? null), now(), p.relay_task_id);
      reconcileMessageDeliveryStatus(db, relay.message_id);
      s.event(
        relay.conversation_id,
        relay.message_id,
        "relay.delivery_receipt",
        receiptEvent,
        p.delivery_status,
      );
      s.delivery.receipt(c.node_id,p.relay_task_id);
      return ack({ relay_task_id: p.relay_task_id });
    }
    if (type === 'agent.health.report') {
      const agent = this.requireAgent(c, String(p.agent_id));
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
        this.publishAgentHealth(String(agent.agent_id), String(agent.node_id), result.record);
      }
      return ack({ agent_id: String(agent.agent_id), state: result.record.state });
    }
    if (type === "node.streaming_delta") return ack(this.streaming(c, p));
    if (type === 'agent.session.ensure') {
      const agent=this.requireAgent(c,String(p.agent_id));
      if(agent.work_mode!=='global' || typeof p.session_id!=='string' || !p.session_id)fail(400,'invalid_scope');
      // The profile commit may still be waiting for this very node's apply response.
      const runtime = (p.main_runtime ?? agent.main_runtime ?? 'dsh') as import('@nano/product-contracts').MainAgentRuntime;
      const predecessors = p.supersedes_session_ids;
      const registration = {scope:'global_main' as const,title:agent.display_name,runtime};
      if (predecessors?.length) {
        // WorkSync may be behind by several runtime switches, even back to the same runtime.
        transaction(db, () => {
          db.prepare(`UPDATE agent_work_sessions
            SET payload=json_remove(json_set(payload,'$.retired',json('true'),'$.retired_reason','runtime_switch'),'$.historical_only')
            WHERE root_agent_id=? AND node_id=? AND scope='global_main' AND session_id IN (SELECT value FROM json_each(?))`)
            .run(agent.agent_id, c.node_id, JSON.stringify(predecessors));
          this.work.register(agent.agent_id,p.session_id,c.node_id,{...registration,supersedes_session_id:predecessors[0]});
        });
      } else this.work.register(agent.agent_id,p.session_id,c.node_id,registration);
      return ack({session_id:p.session_id});
    }
    if (type === 'agent.message.status') {
      const agent=this.requireAgent(c,String(p.agent_id));
      const previous=one(db,'SELECT * FROM agent_message_dispatch_log WHERE dispatch_request_key=? AND source_agent_id=?',`${agent.agent_id}:${String(p.operation_id)}`,agent.agent_id);
      if(!previous)return ack({found:false});
      if(!one(db,'SELECT 1 FROM conversations WHERE id=?',previous.conversation_id) || !agentAvailable(db,agent))fail(404,'conversation_id not found');
      return ack({found:true,conversation_id:previous.conversation_id,message_id:previous.message_id,target_kind:previous.target_kind,target_id:previous.target_id,source_agent_id:agent.agent_id});
    }
    if (type === 'agent.message') {
      const source=String(p.from_session_id??'').replace(/^agent:/,'').split('|tool_call:');
      const agent=this.requireAgent(c,source[0]!);
      if(p.reply_draft!==undefined)fail(422,'reply_draft is retired; use ComposeMessage');
      let publication:AgentPublication;
      try {publication=decodeAgentPublication(p);}catch(error){fail(400,(error as Error).message);}
      return ack(s.publishAgent({...c,kind:'gateway'},agent.agent_id,source[1],publication));
    }
    if (type === "node.system_message") {
      const source =
        p.system_notice?.source_agent_id ??
        p.agent_id ??
        s
          .members(p.conversation_id)
          .find(
            (u) =>
              u.username.startsWith("agent:") &&
              one(
                db,
                "SELECT 1 FROM agent_profiles WHERE agent_id=? AND node_id=?",
                u.username.slice(6),
                c.node_id,
              ),
          )
          ?.username.slice(6);
      const a = this.requireAgent(c, source);
      requireLifecycle(db,a.agent_id,p.lifecycle_revision);
      const personal=one(db,"SELECT * FROM personal_agent_bindings WHERE agent_id=?",a.agent_id);
      if(personal && !this.ctx.personal!.ownerConversation(personal,p.conversation_id))fail(403,"personal_reviewed_delivery_required");
      s.access({ ...c, kind: "gateway" }, p.conversation_id, a.agent_id, "write");
      if (!p.text?.trim()) fail(400, "text required");
      if (p.system_notice) {
        if (
          p.system_notice.kind !== "self_evolution_review" ||
          !Array.isArray(p.system_notice.updated_targets) ||
          p.system_notice.updated_targets.some((x: string) => !["skills", "memory"].includes(x))
        )
          fail(400, "invalid system notice");
      }
      let system = one(db, "SELECT * FROM users WHERE username='system'");
      if (!system) {
        const uid = chatId("u_");
        db.prepare(
          "INSERT INTO users(id,username,display_name,owner_id,created_at) VALUES(?,?,?,?,?)",
        ).run(uid, "system", "System", uid, now());
        system = one(db, "SELECT * FROM users WHERE id=?", uid);
      }
      const m = s.insertMessage(
        p.conversation_id,
        system!.id,
        "system",
        p.text,
        [],
        p.idempotency_key ?? null,
        "completed",
        { system_notice: p.system_notice ? { ...p.system_notice, source_agent_display_name: a.display_name } : undefined },
      );
      return ack({ message_id: m.id });
    }

    if (type === "agent.config.boundary") {
      const a = this.requireAgent(c, p.agent_id);
      s.access({ ...c, kind: "gateway" }, p.conversation_id, a.agent_id, "write");
      const m = s.message(p.before_message_id);
      if (m.conversation_id !== p.conversation_id) fail(400, "anchor not found");
      let b = one(
        db,
        "SELECT * FROM agent_config_boundaries WHERE conversation_id=? AND before_message_id=? AND runtime_fingerprint=?",
        p.conversation_id,
        p.before_message_id,
        p.runtime_fingerprint,
      );
      if (!b) {
        const id = randomUUID();
        const e = s.event(p.conversation_id, p.before_message_id, "agent.config.changed", {
          id,
          agent_id: p.agent_id,
          before_message_id: p.before_message_id,
          applied_at: p.applied_at ?? now(),
        });
        db.prepare("INSERT INTO agent_config_boundaries VALUES(?,?,?,?,?,?,?,?,?)").run(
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
      return ack({ request_id: p.request_id, boundary_id: b.boundary_id });
    }
    fail(400, "unsupported_message_type");
  }
  requireAgent(c: Connection, id: string): Row {
    const a = one(
      this.ctx.db,
      "SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=? AND owner_id=? AND is_stale=0",
      id,
      c.node_id,
      c.owner_id,
    );
    if (!agentAvailable(this.ctx.db, a)) fail(403, "agent_not_accessible");
    if(one(this.ctx.db,'SELECT 1 FROM personal_agent_bindings WHERE agent_id=?',id)) this.ctx.personal!.authority(c,{agent_id:id});
    return a!;
  }
  streaming(c:Connection,p:unknown):ChatStreamReceipt {return this.chat.receive(c,p);}
  relayMessage(m: Row, a: Row, key: string, extra: Row = {}, options: {deferDelivery?: boolean} = {}) {
    const suffix = `:${a.agent_id}`;
    const baseKey = key.endsWith(suffix) ? key.slice(0, -suffix.length) : key;
    this.ctx.messaging.dispatchMessageRelays(m as ChatMessage, {
      agents: [a],
      key: baseKey,
      extra: () => extra,
      deferDelivery: options.deferDelivery,
    });
  }
  /** Persist Agent reply recipients inside the caller transaction when delivery is deferred. */
  groupReply(messageId: string, options: {deferDelivery?: boolean} = {}) {
    return this.ctx.messaging.dispatchAgentMessageRelays(messageId, options);
  }
  /** Replay submitted permission responses only for active running replies and active worker permission cards. */
  replaySubmittedPermissions(c: Pick<Connection, "node_id" | "node_epoch">) {
    for (const row of all(
      this.ctx.db,
      `SELECT id,permission_request_json FROM messages
       WHERE delivery_status='running' AND permission_request_json LIKE '%submitted%'
       UNION
       SELECT m.id,m.permission_request_json FROM worker_permission_cards w
       JOIN messages m ON m.id=w.message_id
       WHERE w.pending_until IS NOT NULL AND m.permission_request_json LIKE '%submitted%'`,
    )) {
      for (const permission of JSON.parse(row.permission_request_json)) {
        if (permission.worker) {
          try {
            this.ctx.messaging.workerPermissions.authorize(
              this.ctx.messaging.message(row.id),
              permission,
              permission.decided_by,
            );
          } catch {
            continue;
          }
        }
        if (
          permission.status === "submitted" &&
          permission.node_id === c.node_id &&
          permission.node_epoch === c.node_epoch
        ) {
          this.send(c.node_id, {
            type: "node.streaming_delta",
            payload: {
              lifecycle_revision: permission.lifecycle_revision,
              kind: "permission_response",
              message_id: row.id,
              request_id: permission.request_id,
              decision: permission.decision,
              reason: permission.reason ?? "",
            },
          });
        }
      }
    }
  }
  shutdown() {
    this.rpc.close();
    this.trajectory.shutdown();
    this.ctx.messaging.delivery.stop();
    for (const c of this.nodes.values()) {
      this.disconnect(c, "server_shutdown");
      c.socket.close(1001, "server_shutdown");
    }
    for (const b of this.browsers) closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.goingAway);
  }
}
export function registerSockets(app: FastifyInstance, ctx: ImContext) {
  const g = ctx.gateway;
  app.get(chatRelayHttp.gatewaySocket.route.url, { websocket: true }, (socket, req) => {
    const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const identity = ctx.identity.authenticateRuntime(token);
    if (!identity) {
      socket.close(1008);
      return;
    }
    const c: Connection = {
      ...identity,
      socket,
      token: randomBytes(32).toString("base64url"),
      connectedAt: Date.now(),
      lastSeen: Date.now(),
    };
    let registration = Promise.resolve();
    let inFlight=0;
    let queued = 0,
      windowAt = Date.now(),
      framesInWindow = 0;
    socket.on("message", (raw) => {
      if (Date.now() - windowAt >= 60000) {
        windowAt = Date.now();
        framesInWindow = 0;
      }
      if (++framesInWindow > 3000) {
        socket.close(1013);
        return;
      }
      const bytes = Array.isArray(raw) ? raw.reduce((n, b) => n + b.byteLength, 0) : raw.byteLength;
      if (bytes > 2 * 1024 * 1024 || queued + bytes > 4 * 1024 * 1024) {
        socket.close(1009);
        return;
      }
      queued += bytes;
      if (++inFlight>16) {socket.close(1013);return;}
      const process = async () => {
        let frame: Row = {};
        try {
          const decoded: unknown = JSON.parse(raw.toString());
          frame = nodeToImFrame(decoded);
          if(frame.type!=='node.register')await registration;
          try { checkNodeChatOperation(frame.type,frame.payload); }
          catch (error) { fail(400,error instanceof Error && error.message.startsWith('unsupported_message_type') ? 'unsupported_message_type' : 'invalid_message'); }
          const result = await g.handle(c, frame.type, frame.payload);
          if (frame.type === 'node.register' && result.type === 'ack') nodeRegistrationAck.provided.parse(result.payload);
          g.write(socket, {...result,payload:{...result.payload,request_id:frame.payload?.request_id}});
          if (frame.type === "node.register" && result.type === "ack") {
            ctx.updates?.reconnect(c);
            g.channelInitialize?.(c.node_id);
            g.eventSourceInitialize?.(c.node_id);
            ctx.messaging.workerPermissions.expire();
            g.replaySubmittedPermissions(c);
            ctx.messaging.delivery.drain(c.node_id);
          }
        } catch (e) {
          const status = (e as { statusCode?: number }).statusCode;
          const code = (e as Error)?.message ?? String(e);
          if (
            e instanceof GatewayReplyError ||
            status === undefined ||
            status >= 500 ||
            code === "invalid_message" ||
            code === "unsupported_message_type"
          ) {
            nodeProcess.stderr.write(
              `[im-gateway] node=${c.node_id} frame=${String(frame.type ?? "unknown")} rejected (${status ?? "unhandled"}): ${(e as Error)?.stack ?? code}\n`,
            );
          }
          // A command may already have committed. A disconnect lets the Node reconcile an unknown delivery.
          if (e instanceof GatewayReplyError) {socket.close(1011,"invalid IM receipt");return;}
          g.write(socket, {
            type: "error",
            payload: {
              code: (e as Error).message,
              ...((e as {statusCode?:number;detail?:unknown}).statusCode === 422 && typeof (e as any).detail === 'object'
                ? {detail:(e as any).detail} : {}),
              message_type: frame.type,
              request_id: frame.payload?.request_id,
              journal_id: frame.payload?.journal_id,
            },
          });
          if ((e as any).statusCode === 403 && !g.valid(c)) socket.close(1008);
        } finally {
          queued -= bytes; inFlight--;
        }
      };
      const task=process();
      if (!g.nodes.has(c.node_id)) registration=task;
      void task;
    });
    socket.on("close", () => g.disconnect(c));
  });
  const rateLimitedUserRequests = new WeakSet<object>();
  app.get(
    chatRelayHttp.userSocket.route.url,
    {
      websocket: true,
      // Enforce source IP rate limits BEFORE HTTP 101 upgrade so abusive/storm reconnects
      // receive HTTP 429 + Retry-After instead of a misleading `onopen` + immediate close.
      preHandler: async (req, reply) => {
        if (!(req as { ws?: boolean }).ws) return;
        if (!isTrustedBrowserOrigin(ctx, req.headers.origin, req)) {
          return reply.code(403).send({ detail: "browser origin not allowed" });
        }
        try {
          ctx.identity.rateLimit(`ws:source:${rateLimitSource(req)}`, 30, 60);
        } catch (err) {
          const retryAfter = Math.max(
            1,
            Number((err as { retry_after?: number }).retry_after ?? Gateway.USER_WS_BUSY_RETRY_AFTER_SECONDS),
          );
          return reply
            .code(429)
            .header("Retry-After", String(retryAfter))
            .send({ detail: "temporarily rate limited", retry_after: retryAfter });
        }
        rateLimitedUserRequests.add(req.raw);
      },
    },
    (socket, req) => {
      const checkedInPreHandler = rateLimitedUserRequests.has(req.raw);
      rateLimitedUserRequests.delete(req.raw);
      const origin = req.headers.origin;
      if (!isTrustedBrowserOrigin(ctx, origin, req)) {
        closeUserStream(socket, USER_STREAM_CLOSE_CODES.policyViolation);
        return;
      }
      if (!checkedInPreHandler) {
        try {
          ctx.identity.rateLimit(`ws:source:${rateLimitSource(req)}`, 30, 60);
        } catch {
          closeUserStream(socket, USER_STREAM_CLOSE_CODES.tryAgainLater);
          return;
        }
      }
      const session = ctx.identity.consumeTicket(query(req, chatRelayHttp.userSocket.route).ticket ?? "");
      if (!session) {
        closeUserStream(socket, USER_STREAM_CLOSE_CODES.policyViolation);
        return;
      }
      const userId = String(session.user_id);
      g.evictOldestUserBrowsers(userId, Gateway.USER_WS_MAX_CONNECTIONS - 1);
      const connectedAt = Date.now();
      let windowAt = connectedAt,
        framesInWindow = 0;
      const b: Browser = {
        socket,
        userId,
        sessionId: session.session_id,
        ready: false,
        cursor: 0,
        connectedAt,
        lastSeen: connectedAt,
      };
      g.browsers.add(b);
      g.write(socket, userStreamReady);
      socket.on("pong", () => {
        b.lastSeen = Date.now();
      });
      const timer = setTimeout(() => {
        if (g.browserValid(b)) g.replay(b, 0);
        else closeUserStream(socket, USER_STREAM_CLOSE_CODES.policyViolation);
      }, 30000);
      socket.on("message", (raw) => {
        if (Date.now() - windowAt >= 60000) {
          windowAt = Date.now();
          framesInWindow = 0;
        }
        if (++framesInWindow > 120) {
          closeUserStream(socket, USER_STREAM_CLOSE_CODES.tryAgainLater);
          return;
        }
        if (
          (Array.isArray(raw) ? raw.reduce((n, b) => n + b.byteLength, 0) : raw.byteLength) > 65536
        ) {
          closeUserStream(socket, USER_STREAM_CLOSE_CODES.messageTooBig);
          return;
        }
        if (!g.browserValid(b)) {
          closeUserStream(socket, USER_STREAM_CLOSE_CODES.policyViolation);
          return;
        }
        b.lastSeen = Date.now();
        try {
          const p = userControl(JSON.parse(raw.toString()));
          if (p?.op === "resume") {
            clearTimeout(timer);
            g.replay(
              b,
              p.after_event_id, p.contacts_revision,
            );
          } else if (p?.op === "ping") g.write(socket,userPong);
        } catch (err) {
          nodeProcess.stderr.write(
            `[im-gateway] user=${b.userId} control frame rejected: ${(err as Error)?.message ?? String(err)}\n`,
          );
          closeUserStream(socket, USER_STREAM_CLOSE_CODES.unsupportedData);
        }
      });
      socket.on("close", () => {
        clearTimeout(timer);
        g.browsers.delete(b);
      });
    },
  );
}
