import type { ToNodeRequest } from '@nano/product-contracts/im-chat-http';
import {
  chatRelayHttp,
  decodeRelayInput,
  checkNodeNotice,
  checkGatewayReply,
  imToNodeFrame,
  userEventFrame,
  userResync,
  USER_STREAM_CLOSE_CODES,
} from '@nano/product-contracts/im-chat-http';
import { canAgentAccessConversation, canDeliverRelayToNode } from './collaboration.js';
import { directStreamWriter } from './conversation-access.js';
import { registerWorkRedactions } from './work-sync.js';
import { NodeRpc } from './node-rpc.js';
import { decodeNodeResult, isRecord } from './node-rpc-values.js';
import { configurationOperations } from './configuration-assembly.js';
import type { AgentConfigUpdatedEvent } from './control.js';
import { reportAgentDeletion, reportOrphanIncompleteDeletion, requireDeletionOperation } from './agent-deletion.js';
import { AgentLifecycles, lifecycleAllows, requireLifecycle } from './agent-lifecycle.js';
import type { AgentHealthSummary, ChatMessage, TaskExecutionState } from '@nano/product-contracts';
import { ownerEnabled, agentAvailable } from './identity.js';
import { isTrustedBrowserOrigin } from './server.js';
import { ChatStreaming } from './chat-streaming.js';
import type { ChatStreamReceipt } from '@nano/product-contracts';
import nodeProcess from 'node:process';
import type { FastifyInstance } from 'fastify';
import type WebSocket from 'ws';
import { all, one, fail, type Row, type ImContext } from './context.js';
import { TaskGraphService } from './task-graphs.js';
import { Work } from './work.js';
import { TrajectoryObservers } from './trajectory.js';
import { UserEvents } from './gateway-user-events.js';
import { BrowserConnections } from './browser-connections.js';
import { closeUserStream, userStreamAdmission, type Browser } from './gateway-user-stream.js';
import { NodeRegistration } from './gateway-registration.js';
import { connectNodeStream } from './gateway-node-stream.js';
import { deliveryReceipt, stageCompletion } from './gateway-delivery-receipts.js';
import { isTaskGraphMutation, syncTaskContext, taskExecution, taskGraphCommand } from './gateway-task-commands.js';
import {
  reportAgentHealth,
  ensureAgentSession,
  agentMessageStatus,
  publishAgentMessage,
  publishSystemMessage,
  recordConfigBoundary,
} from './gateway-agent-messages.js';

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
  pa_deletion_v1?: boolean;
  workEdgeRelay?: boolean;
};
export { closeUserStream } from './gateway-user-stream.js';

export class Gateway {
  private readonly chat: ChatStreaming<Connection>;
  private closing = false;

  /** Socket handlers can outlive their transport, including across a registration barrier. */
  get shuttingDown(): boolean {
    return this.closing;
  }

  readonly nodes = new Map<string, Connection>();
  readonly browsers = new BrowserConnections();
  private readonly events = new UserEvents(this);
  activeUserBrowserCount(userId: string): number {
    let active = 0;
    for (const browser of this.browsers.connected.get(userId) ?? []) {
      if (browser.socket.readyState === 3) {
        this.browsers.delete(browser);
        continue;
      }
      if (browser.userId === userId && browser.socket.readyState === 1) active += 1;
    }
    return active;
  }
  private lastLateReplyRequestId: string | null = null;
  private readonly rpc = new NodeRpc<Connection>({
    current: (nodeId) => this.nodes.get(nodeId),
    windows: (nodeId) => this.nodes.get(nodeId)?.managedWindows === true,
    send: (nodeId, frame) => this.send(nodeId, frame),
    updating: (nodeId) => !!this.ctx.updates?.gate(nodeId),
    onLateReply: (event) => {
      this.lastLateReplyRequestId = event.requestId;
      nodeProcess.stderr.write(
        `[im-gateway] node=${event.nodeId} late_reply command=${event.command} type=${event.responseType} request_id=${event.requestId} reason=${event.reason} timeout_ms=${event.timeoutMs} late_by_ms=${event.ageMs}\n`,
      );
    },
    onUncorrelatedReply: (connection, event) => {
      nodeProcess.stderr.write(
        `[im-gateway] node=${connection.node_id} uncorrelated_reply type=${event.responseType} request_id=${event.requestId}\n`,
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
  private readonly registration: NodeRegistration;
  constructor(readonly ctx: ImContext) {
    this.registration = new NodeRegistration(this, (connection, status, extra) =>
      this.publishNodeStatus(connection, status, extra),
    );
    this.chat = new ChatStreaming(ctx.db, ctx.messaging?.records, {
      observeStart: (agent, message, source, run) => ctx.usageFacts?.chatStart(agent, message, source, run),
      observeEnd: (agent, message, outcome, error, elapsed) =>
        ctx.usageFacts?.chatEnd(agent, message, outcome, error, elapsed),
      workerPermissions: ctx.messaging?.workerPermissions,
      directWriter: (connection, id, cid) => directStreamWriter(ctx.db, connection, id, cid),
      requireAgent: (connection, id) => {
        const agent = this.requireAgent(connection, id, 'stream');
        return { agent_id: agent.agent_id, work_mode: agent.work_mode };
      },
      requirePersonalConversation: (agentId, cid) => {
        const binding = one(ctx.db, 'SELECT * FROM personal_agent_bindings WHERE agent_id=?', agentId);
        if (binding && !ctx.personal!.ownerConversation(binding, cid)) fail(403, 'personal_reviewed_delivery_required');
      },
      agentUserId: (id) => ctx.messaging.agentUser(id).id,
      resolveTarget: (id, target) => ctx.messaging.resolveTarget(id, target),
      access: (connection, cid, id) => {
        ctx.messaging.access({ ...connection, kind: 'gateway' }, cid, id, 'write');
      },
      groupReply: (id, options) => this.groupReply(id, options),
      publishCommitted: (frame) => ctx.messaging.publishCommitted(frame),
      publishUnhidden: (conversationId, userIds) => ctx.messaging.publishUnhidden(conversationId, userIds),
      wakePersonalEvent: (eventId) => ctx.messaging.wakePersonalEvent(eventId),
      onThreadReply: (messageId) => ctx.threadTitles?.onThreadReply(messageId),
      deliverRelays: (relays) => ctx.messaging.deliverRelays(relays),
    }, ctx.messaging?.commits);
    this.work = new Work(ctx);
    this.trajectory = new TrajectoryObservers(ctx);
    const runtimeReads = new Map<string, { connection: Connection; read: Promise<TaskExecutionState> }>();
    this.tasks = new TaskGraphService(ctx.db, ctx.messaging, undefined, {
      now: ctx.now,
      runtime: async (agentId) => {
        const agent = one(ctx.db, 'SELECT node_id FROM agent_profiles WHERE agent_id=? AND is_stale=0', agentId);
        const connection = agent && this.nodes.get(agent.node_id);
        if (!connection || !this.valid(connection)) return { state: 'offline' };
        const pending = runtimeReads.get(agentId);
        if (pending?.connection === connection) return pending.read;
        const read = this.request(agent.node_id, 'task.execution.state', { agent_id: agentId })
          .then(
            ({ state }): TaskExecutionState => ({ state: state === 'running' || state === 'idle' ? state : 'unknown' }),
          )
          .finally(() => {
            if (runtimeReads.get(agentId)?.connection === connection) runtimeReads.delete(agentId);
          });
        runtimeReads.set(agentId, { connection, read });
        return read;
      },
      inspect: async (input) => {
        const agent = one(ctx.db, 'SELECT node_id FROM agent_profiles WHERE agent_id=? AND is_stale=0', input.agent_id);
        if (!agent) throw new Error('Task owner is unavailable');
        const proof = await this.request(agent.node_id, 'task.wait.validate', input);
        if (proof.error) throw new Error(proof.error);
        if (typeof proof.valid !== 'boolean' || typeof proof.checked_at !== 'string')
          throw new Error('Invalid task wait inspection');
        return { ...proof, valid: proof.valid, checked_at: proof.checked_at };
      },
      changed: (change) => {
        for (const row of all(ctx.db, 'SELECT agent_id,node_id FROM agent_profiles WHERE is_stale=0'))
          if (change.agent_ids.includes(row.agent_id))
            this.send(row.node_id, { type: 'task.execution.changed', payload: { ...change, agent_id: row.agent_id } });
      },
    });
    for (const state of all(ctx.db, "SELECT * FROM agent_lifecycle WHERE desired='disabled'"))
      this.tasks.freezeAgent(state.agent_id, state.actor_user_id, state.revision, false);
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
      'SELECT s.owner_id,s.node_epoch FROM node_binding_state s LEFT JOIN nodes n ON n.node_id=s.node_id WHERE s.node_id=? AND (n.node_id IS NULL OR n.revoked_at IS NULL)',
      c.node_id,
    );
    return (
      !!r &&
      r.owner_id === c.owner_id &&
      r.node_epoch === c.node_epoch &&
      ownerEnabled(this.ctx.db, r.owner_id)
    );
  }
  write(socket: WebSocket, frame: Row) {
    if (socket.readyState !== 1) return false;
    if (socket.bufferedAmount > 4 * 1024 * 1024) {
      closeUserStream(socket, USER_STREAM_CLOSE_CODES.tryAgainLater, 'outbound backlog');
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
      else checkNodeNotice(frame.type, frame.payload);
    }
    socket.send(JSON.stringify(frame));
    return true;
  }
  send(nodeId: string, frame: ToNodeRequest): boolean;
  send(nodeId: string, frame: Row): boolean {
    const c = this.nodes.get(nodeId);
    if (
      frame.type === 'agent.work.stop' &&
      !lifecycleAllows(this.ctx.db, frame.payload.agent_id, frame.payload.lifecycle_revision)
    )
      return false;
    if (
      frame.type === 'agent.work.permission' &&
      !lifecycleAllows(this.ctx.db, frame.payload.root_agent_id, frame.payload.lifecycle_revision)
    )
      return false;
    if (frame.type === 'relay.message') {
      if (this.ctx.updates?.gate(nodeId)) return false;
      if (!canDeliverRelayToNode(this.ctx.db, nodeId, frame.payload)) return false;
    }
    if (frame.type === 'node.streaming_delta' && frame.payload?.kind === 'permission_response') {
      const message = one(
        this.ctx.db,
        'SELECT m.conversation_id,u.username FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE m.id=?',
        frame.payload.message_id,
      );
      const profile = message?.username?.startsWith('agent:')
        ? one(
            this.ctx.db,
            'SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=?',
            message.username.slice(6),
            nodeId,
          )
        : undefined;
      const conversation = message
        ? one(this.ctx.db, 'SELECT * FROM conversations WHERE id=?', message.conversation_id)
        : undefined;
      if (
        !canAgentAccessConversation(this.ctx.db, profile, conversation) ||
        !lifecycleAllows(this.ctx.db, profile!.agent_id, frame.payload.lifecycle_revision)
      )
        return false;
    }
    return !!c && this.valid(c) && this.write(c.socket, frame);
  }
  closeUser(id: string) {
    this.trajectory.closeUser(id);
    for (const b of this.browsers.connected.get(id) ?? [])
      closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
  }
  closeSession(id: string) {
    this.trajectory.closeSession(id);
    for (const b of this.browsers)
      if (b.sessionId === id) closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
  }
  /** Persist loss of the current connection before closing its transport.
   *
   * Args:
   *   connection: Socket owner; a replaced connection cannot take its successor offline.
   *   reason: Local diagnostic category, never remote payload text.
   */
  disconnect(connection: Connection, reason = 'connection_closed') {
    this.rpc.disconnect(connection);
    this.trajectory.closeDevice(connection);
    if (this.nodes.get(connection.node_id) !== connection) return;
    this.nodes.delete(connection.node_id);
    this.work.disconnect(connection);
    this.ctx.messaging.delivery.disconnect(connection.node_id);
    this.ctx.db
      .prepare("UPDATE nodes SET status='offline',last_error=? WHERE node_id=?")
      .run(reason, connection.node_id);
    this.publishNodeStatus(connection, 'offline', { last_error: reason });
  }
  private publishNodeStatus(connection: Connection, status: string, extra: Row = {}) {
    this.broadcast([connection.owner_id], {
      op: 'event',
      event_type: 'node.status_changed',
      data: { node_id: connection.node_id, status, ...extra },
    });
    this.events.sendAgentStatuses({ kind: 'node', nodeId: connection.node_id, ownerId: connection.owner_id, status });
  }
  publishAgentHealth(agentId: string, nodeId: string, health: AgentHealthSummary) {
    this.events.sendAgentStatuses({ kind: 'health', agentId, nodeId, health });
  }
  publishPersonalRuntimeAvailability(agentId: string, nodeId: string, available: boolean) {
    this.events.sendAgentStatuses({ kind: 'runtime', agentId, nodeId, runtimeUnavailable: !available });
  }
  /** Broadcast committed/rejected configuration results so remote settings/chat views converge without polling. */
  publishAgentConfigUpdated(event: AgentConfigUpdatedEvent) {
    this.broadcast([event.ownerId], {
      op: 'event',
      event_type: 'agent.config.updated',
      data: {
        agent_id: event.agentId,
        ...(event.displayName !== undefined ? { display_name: event.displayName } : {}),
        ...(event.profileVersion !== undefined ? { profile_version: event.profileVersion } : {}),
        operation_id: event.operationId,
        status: event.status,
        ...(event.changedKeys?.length ? { changed_keys: event.changedKeys } : {}),
        ...(event.errorCode ? { error_code: event.errorCode } : {}),
        ...(event.message ? { message: event.message } : {}),
      },
    });
  }
  private scheduleSettledConfigApply(c: Connection, p: Row): boolean {
    const operationId = typeof p.operation_id === 'string' && p.operation_id.trim() ? p.operation_id.trim() : null;
    if (!operationId || (p.status !== 'applied' && p.status !== 'rejected')) return false;
    const row = one(
      this.ctx.db,
      'SELECT operation_id, agent_id, owner_id, status FROM agent_config_operations WHERE operation_id=? AND node_id=? AND owner_id=?',
      operationId,
      c.node_id,
      c.owner_id,
    );
    if (!row) return false;
    if (row.status === 'pending' || row.status === 'gateway_applied') {
      let decoded: import('@nano/product-contracts').ConfigurationResult | undefined;
      try {
        decoded = decodeNodeResult('agent.config.apply', p);
      } catch {
        decoded = undefined;
      }
      const ops = configurationOperations(this.ctx);
      const agentId = String(row.agent_id);
      const ownerId = String(row.owner_id);
      void ops.serialized(agentId, () => ops.recover(agentId, ownerId, decoded)).catch(() => undefined);
    }
    return true;
  }

  revokeNode(id: string) {
    const connection = this.nodes.get(id);
    if (!connection) return;
    this.disconnect(connection, 'authority_revoked');
    connection.socket.close(1008, 'authority_revoked');
  }
  revokeOwner(id: string) {
    for (const c of this.nodes.values()) if (c.owner_id === id) this.revokeNode(c.node_id);
    this.closeUser(id);
  }
  broadcast(audience: string[] | 'conversation-readers', frame: Row) {
    this.events.broadcast(audience, frame);
  }
  validBrowserSessionIds(sessionIds: string[]): Set<string> {
    if (!sessionIds.length) return new Set();
    const single = sessionIds.length === 1;
    const match = single ? '= ?' : 'IN (SELECT value FROM json_each(?))';
    return new Set(
      all(
        this.ctx.db,
        `SELECT s.session_id FROM auth_sessions s JOIN users u ON u.id=s.user_id
          WHERE s.session_id ${match} AND s.revoked=0 AND s.epoch=u.auth_epoch
            AND s.expires_at>? AND u.membership_status='active'`,
        single ? sessionIds[0] : JSON.stringify(sessionIds),
        Math.floor(Date.now() / 1000),
      ).map((r) => String(r.session_id)),
    );
  }
  browserValid(b: Pick<Browser, 'sessionId'>) {
    return this.validBrowserSessionIds([b.sessionId]).has(b.sessionId);
  }
  replay(b: Browser, cursor: number, contactsAtSync?: string) {
    this.events.replay(b, cursor, contactsAtSync);
  }
  register(c: Connection, p: Row): Row {
    return this.registration.register(c, p);
  }
  private readonly taskWrites = new Map<string, Set<Promise<Row>>>();
  async handle(c: Connection, type: string, p: Row, bytes?: number): Promise<Row> {
    if (this.closing) fail(503, 'server_shutdown');
    const completion = type === 'node.delivery_receipt' && p.delivery_status === 'completed'
      && typeof p.external_source_message_id !== 'string' && this.ctx.messaging?.commits?.batching
      && !one(this.ctx.db, 'SELECT 1 FROM agent_failure_notices WHERE active_retry_relay_id=?', p.relay_task_id);
    if (!completion && (type !== 'node.streaming_delta' || p.kind !== 'message_delta')) this.chat.flush();
    const key = `${c.node_id}:${p.agent_id}`;
    // A timed-out client does not cancel its server-side write. Stop waits for that
    // outcome before its atomic pause, including PA-reviewed commits.
    if (type === 'task.execution.pause') {
      await Promise.allSettled([...(this.taskWrites.get(key) ?? [])]);
      if (this.closing) fail(503, 'server_shutdown');
    }
    const work = this.handleFrame(c, type, p, bytes, completion);
    if (type === 'pa.action.commit' || (type === 'task_graph.command' && isTaskGraphMutation(p.action))) {
      const writes = this.taskWrites.get(key) ?? new Set<Promise<Row>>();
      this.taskWrites.set(key, writes);
      writes.add(work);
      void work
        .finally(() => {
          writes.delete(work);
          if (!writes.size) this.taskWrites.delete(key);
        })
        .catch(() => {});
    }
    const reply = await work;
    checkGatewayReply(type, imToNodeFrame(reply), p);
    return reply;
  }
  private async handleFrame(c: Connection, type: string, p: Row, bytes?: number, completion = false): Promise<Row> {
    const db = this.ctx.db;
    const ack = (extra: Row = {}) => ({
      type: 'ack',
      payload: { message_type: type, request_id: p.request_id, ...extra },
    });
    const delta = type === 'node.streaming_delta' && p.kind === 'message_delta';
    if (type === 'node.register') {
      const result = this.register(c, p);
      this.registration.observeRegistration(c, p);
      return ack(result);
    }
    const validateConnection = () => {
      if (this.nodes.get(c.node_id) !== c || !this.valid(c) || p.node_id !== c.node_id) fail(403, 'node_not_registered');
      c.lastSeen = Date.now();
    };
    if (delta || completion) {
      // Reject a replaced socket before opening a batch. Ownership may still change before commit.
      if (this.nodes.get(c.node_id) !== c) fail(403, 'node_not_registered');
      if (completion) {
        const size = bytes ?? Buffer.byteLength(JSON.stringify(p));
        return ack(await this.ctx.messaging.commits.enqueue(size, () => {
          validateConnection();
          return stageCompletion(this, c, p);
        }));
      }
      return ack(await this.chat.enqueueDelta(c, p, validateConnection, bytes));
    }
    validateConnection();
    if (type === 'agent.deletion.work') {
      if (!c.agent_deletion_v1) fail(409, 'node_upgrade_required');
      const operation = requireDeletionOperation(this.ctx, c, p);
      if (operation.state === 'deleted') return ack();
      await registerWorkRedactions(
        this.ctx,
        c,
        { agent_id: operation.agent_id, operation_id: operation.operation_id },
        p.manifest,
      );
      return ack();
    }
    if (type === 'agent.deletion.report') {
      if (!c.agent_deletion_v1) fail(409, 'node_upgrade_required');
      reportAgentDeletion(this.ctx, requireDeletionOperation(this.ctx, c, p), p);
      return ack();
    }
    if (type === 'agent.deletion.orphan_incomplete') {
      if (!c.agent_deletion_v1) fail(409, 'node_upgrade_required');
      reportOrphanIncompleteDeletion(this.ctx, c, p);
      return ack();
    }
    if (type === 'agent.lifecycle.report') {
      this.requireAgent(c, p.agent_id);
      if (!c.agent_lifecycle_v1) fail(409, 'node_upgrade_required');
      new AgentLifecycles(this.ctx).report(p.agent_id, p);
      return ack();
    }
    if (type === 'task.execution.frozen_schedules') {
      this.requireAgent(c, p.agent_id);
      return ack({
        schedule_ids: all(db, 'SELECT schedule_id FROM task_lifecycle_schedules WHERE agent_id=?', p.agent_id).map(
          (row) => row.schedule_id,
        ),
      });
    }
    const effect =
      type === 'agent.message' ||
      type === 'agent.config.boundary' ||
      (type === 'pa.agent.creation' && p.action === 'create') ||
      (type === 'pa.agent.management' && ['update', 'update_role', 'set_enabled', 'reconnect'].includes(p.action)) ||
      (type === 'pa.node.management' &&
        ['rename', 'refresh_workers', 'update_runtime_settings', 'upsert_acp_worker', 'delete_acp_worker'].includes(
          p.action,
        )) ||
      (type === 'task_graph.command' && isTaskGraphMutation(p.action)) ||
      [
        'pa.source.admit',
        'pa.incident.report',
        'pa.action.prepare',
        'pa.action.review-result',
        'pa.action.commit',
        'credential.request.create',
        'credential.request.clear_fence',
        'credential.request.resume_check',
      ].includes(type);
    if (effect) {
      const agentId =
        type === 'agent.message'
          ? String(p.from_session_id ?? '')
              .replace(/^agent:/, '')
              .split('|tool_call:')[0]
          : p.agent_id;
      this.requireAgent(c, agentId);
      requireLifecycle(db, agentId, p.lifecycle_revision);
    }
    if (type === 'node.work.progress') {
      this.requireAgent(c, p.agent_id);
      this.work.live.receive(c, p.agent_id, p.progress);
      return ack();
    }
    if (type === 'node.capabilities.changed') {
      this.registration.capabilitiesChanged(c, p);
      return ack();
    }
    this.lastLateReplyRequestId = null;
    if (this.rpc.accept(c, type, p)) {
      const wasLateReply = typeof p.request_id === 'string' && this.lastLateReplyRequestId === p.request_id;
      this.lastLateReplyRequestId = null;
      // Channel A: ONLY timed-out late replies absorbed by NodeRpc need background DB commit;
      // normal in-time replies are already being committed by the awaiting caller.
      if (wasLateReply && (type === 'agent.config.apply.result' || type === 'agent.create.result')) {
        this.scheduleSettledConfigApply(c, p);
      }
      return ack({ request_id: p.request_id });
    }
    // Channel B: async settlement frame sent by the node after fast-returning `status: 'pending'`.
    if (type === 'agent.config.apply.result' && this.scheduleSettledConfigApply(c, p)) {
      return ack({ request_id: p.request_id });
    }
    if (type.startsWith('pa.')) {
      try {
        return {
          type: `${type}.result`,
          payload: { request_id: p.request_id, ok: true, result: await this.ctx.personal!.handle(c, type, p) },
        };
      } catch (error) {
        const e = error as any;
        const structured =
          isRecord(e.detail) && typeof e.detail.code === 'string'
            ? { ...e.detail, message: typeof e.detail.message === 'string' ? e.detail.message : e.message }
            : { code: typeof e.detail === 'string' ? e.detail : 'personal_operation_failed', message: e.message };
        return { type: `${type}.result`, payload: { request_id: p.request_id, ok: false, error: structured } };
      }
    }
    if (
      [
        'credential.request.create',
        'credential.request.clear_fence',
        'credential.request.resume_check',
        'credential.wakeups.read',
        'credential.wakeups.ack',
      ].includes(type)
    ) {
      try {
        this.requireAgent(c, p.agent_id);
        const svc = this.ctx.credentialRequests!;
        const result =
          type === 'credential.request.create'
            ? svc.create(c, p)
            : type === 'credential.request.clear_fence'
              ? svc.clearFence(c, p)
              : type === 'credential.request.resume_check'
                ? svc.resumeCheck(c, p)
                : type === 'credential.wakeups.read'
                  ? svc.readWakeups(c, p)
                  : type === 'credential.wakeups.ack'
                    ? svc.ackWakeups(c, p)
                    : fail(400, 'unsupported_credential_operation');
        return { type: `${type}.result`, payload: { request_id: p.request_id, ok: true, result } };
      } catch (error) {
        const e = error as any;
        const structured =
          isRecord(e.detail) && typeof e.detail.code === 'string'
            ? { ...e.detail, message: typeof e.detail.message === 'string' ? e.detail.message : e.message }
            : { code: typeof e.detail === 'string' ? e.detail : 'credential_operation_failed', message: e.message };
        return { type: `${type}.result`, payload: { request_id: p.request_id, ok: false, error: structured } };
      }
    }
    if (type === 'node.heartbeat') {
      this.registration.heartbeat(c, p);
      return ack({ node_id: c.node_id });
    }
    if (type === 'agent.work.append')
      return {
        type: 'agent.work.ack',
        payload: this.work.append(c.node_id, p, false, c),
      };
    if (type === 'task.context.sync') return syncTaskContext(this, c, p);
    if (['task.execution.snapshot', 'task.execution.pause', 'task.execution.expire_waiting'].includes(type)) {
      return taskExecution(this, c, type, p);
    }
    if (type === 'task_graph.command') return taskGraphCommand(this, c, p);
    if (type === 'conversation.query') {
      try {
        return {
          type: 'conversation.query.result',
          payload: {
            request_id: p.request_id,
            ok: true,
            result: this.work.query(c, p),
          },
        };
      } catch (e) {
        return {
          type: 'conversation.query.result',
          payload: {
            request_id: p.request_id,
            ok: false,
            error: (e as Error).message,
          },
        };
      }
    }
    if (type.startsWith('channel.') || type === 'channels.bootstrap') {
      if (!this.channelHandler) fail(400, 'channel control unavailable');
      return this.channelHandler(type, p);
    }
    if (
      type === 'event_source.reconcile.result' ||
      type === 'event_source.status' ||
      type === 'event.delivery.ack' ||
      type === 'event.recent_report' ||
      type === 'event_source.proposal.create'
    ) {
      if (!this.eventSourceHandler) fail(400, 'event source control unavailable');
      return this.eventSourceHandler(c, type, p);
    }
    if (type === 'node.delivery_receipt') return ack(deliveryReceipt(this, c, p));
    if (type === 'agent.health.report') return ack(reportAgentHealth(this, c, p));
    if (type === 'node.streaming_delta') return ack(this.streaming(c, p));
    if (type === 'agent.session.ensure') return ack(ensureAgentSession(this, c, p));
    if (type === 'agent.message.status') return ack(agentMessageStatus(this, c, p));
    if (type === 'agent.message') return ack(publishAgentMessage(this, c, p));
    if (type === 'node.system_message') return ack(publishSystemMessage(this, c, p));

    if (type === 'agent.config.boundary') return ack(recordConfigBoundary(this, c, p));
    fail(400, 'unsupported_message_type');
  }
  requireAgent(c: Connection, id: string, projection: 'stream' | 'full' = 'full'): Row {
    const fields = projection === 'stream' ? 'agent_id,work_mode,space_id,is_stale,owner_id' : '*';
    const a = one(
      this.ctx.db,
      `SELECT ${fields} FROM agent_profiles WHERE agent_id=? AND node_id=? AND owner_id=? AND is_stale=0`,
      id,
      c.node_id,
      c.owner_id,
    );
    if (!agentAvailable(this.ctx.db, a)) fail(403, 'agent_not_accessible');
    if (one(this.ctx.db, 'SELECT 1 FROM personal_agent_bindings WHERE agent_id=?', id))
      this.ctx.personal!.authority(c, { agent_id: id });
    return a!;
  }
  streaming(c: Connection, p: unknown): ChatStreamReceipt {
    return this.chat.receive(c, p);
  }
  relayMessage(m: Row, a: Row, key: string, extra: Row = {}, options: { deferDelivery?: boolean } = {}) {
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
  groupReply(messageId: string, options: { deferDelivery?: boolean } = {}) {
    return this.ctx.messaging.dispatchAgentMessageRelays(messageId, options);
  }
  /** Replay submitted permission responses only for active running replies and active worker permission cards. */
  replaySubmittedPermissions(c: Pick<Connection, 'node_id' | 'node_epoch'>) {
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
          permission.status === 'submitted' &&
          permission.node_id === c.node_id &&
          permission.node_epoch === c.node_epoch
        ) {
          this.send(c.node_id, {
            type: 'node.streaming_delta',
            payload: {
              lifecycle_revision: permission.lifecycle_revision,
              kind: 'permission_response',
              message_id: row.id,
              request_id: permission.request_id,
              decision: permission.decision,
              reason: permission.reason ?? '',
            },
          });
        }
      }
    }
  }
  shutdown() {
    if (this.closing) return;
    // Stop node admission first. Accepted writes still need the current bindings during flush.
    this.closing = true;
    this.chat.shutdown();
    this.rpc.close();
    this.trajectory.shutdown();
    this.ctx.messaging.delivery.stop();
    for (const c of this.nodes.values()) {
      this.disconnect(c, 'server_shutdown');
      c.socket.close(1001, 'server_shutdown');
    }
    for (const b of this.browsers) closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.goingAway);
  }
}
export function registerSockets(app: FastifyInstance, ctx: ImContext) {
  app.get(chatRelayHttp.gatewaySocket.route.url, { websocket: true }, (socket, req) => {
    const stream = connectNodeStream(ctx, socket, req.headers.authorization);
    if (!stream) return;
    socket.on('message', stream.message);
    socket.on('close', stream.close);
  });
  const users = userStreamAdmission(ctx, isTrustedBrowserOrigin);
  app.get(chatRelayHttp.userSocket.route.url, { websocket: true, preHandler: users.preHandler }, (socket, req) => {
    const stream = users.connect(socket, req);
    if (!stream) return;
    socket.on('pong', stream.pong);
    socket.on('message', stream.message);
    socket.on('close', stream.close);
  });
}
