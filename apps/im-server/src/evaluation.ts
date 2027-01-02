import { randomUUID } from 'node:crypto';
import { copyFileSync } from 'node:fs';
import { backup } from 'node:sqlite';
import type WebSocket from 'ws';
import type { EvaluationHistory, RelayInput, TaskCardRef } from '@nano/product-contracts';
import { nodeCommands } from '@nano/product-contracts/node-rpc';
import { openDatabase } from './db.js';
import { createIdentity } from './identity.js';
import { Gateway, type Connection } from './gateway.js';
import { Messaging } from './messaging.js';
import { PersonalAgents } from './personal-agent.js';
import { all, one, transaction, type ImContext } from './context.js';

export interface EvaluationChatOptions {
  path: string;
  snapshot?: string;
  nodeId: string;
  agentId: string;
  ownerId: string;
  bindingId: string;
  conversationId: string;
  rootSessionId: string;
  startTime: number;
  collaborationScope?: 'team' | 'owner_only';
  /** Select personal PA binding vs ordinary non-PA Global Agent (default `'personal'`). */
  agentKind?: 'personal' | 'global';
  /** Display name for the evaluated Agent and its owner DM conversation. */
  displayName?: string;
  onGatewayFrame?: (frame: { type: string; payload: unknown }) => void;
  taskRuntimeHooks?: {
    state?: (agentId: string) => Promise<{ state: 'running' | 'idle' | 'unknown' }> | { state: 'running' | 'idle' | 'unknown' };
    validateWait?: (input: Record<string, unknown>) => Promise<{
      valid: boolean;
      checked_at: string;
      owner_agent_id?: string;
      session_id?: string;
      next_check_at?: string | null;
      reason_code?: string;
      reason?: string;
    }> | {
      valid: boolean;
      checked_at: string;
      owner_agent_id?: string;
      session_id?: string;
      next_check_at?: string | null;
      reason_code?: string;
      reason?: string;
    };
  };
}

export interface EvaluationObservedParticipant {
  username: string;
  displayName: string;
  isOwner?: boolean;
}

export interface EvaluationOutboundRecord {
  channel: 'agent.message' | 'pa.action.commit' | 'task_graph';
  conversationId: string;
  target: string;
  content: string;
  asOwner: boolean;
  messageId?: string;
  createdAt: string;
  conversationTitle?: string;
  recipientDisplayNames?: string[];
  taskCards?: TaskCardRef[];
  interactive?: unknown;
}

/** Isolated offline IM storage using the ordinary product query and projection path.
 *
 * No listener, delivery worker or production configuration is started. The caller
 * owns one database per phase and only exposes it through product tools.
 */
export class EvaluationChat {
  private readonly ctx: ImContext;
  private readonly principal: { node_id: string; owner_id: string; node_epoch: number };
  private readonly agentKind: 'personal' | 'global';
  private readonly displayName: string;
  private readonly agentUserId: string;
  private readonly connection: Connection;
  private readonly outbound: EvaluationOutboundRecord[] = [];
  private logicalNowMs: number;
  private gatewayFrameHandler?: EvaluationChatOptions['onGatewayFrame'];
  private taskRuntimeHooks?: EvaluationChatOptions['taskRuntimeHooks'];
  private closed = false;

  /** Create a case database, or a writable copy of its sealed chat state.
   * Args:
   *   options: Isolated database paths and the case's persistent PA relationship.
   */
  constructor(private readonly options: EvaluationChatOptions) {
    this.logicalNowMs = options.startTime;
    this.agentKind = options.agentKind ?? 'personal';
    this.displayName = options.displayName ?? (this.agentKind === 'global' ? 'Global Agent' : 'Personal Assistant');
    this.gatewayFrameHandler = options.onGatewayFrame;
    this.taskRuntimeHooks = options.taskRuntimeHooks ? { ...options.taskRuntimeHooks } : undefined;
    if (options.snapshot) copyFileSync(options.snapshot, options.path);
    const db = openDatabase(options.path);
    try {
      const { nodeId, agentId, ownerId, bindingId, conversationId, rootSessionId } = options;
      const at = new Date(options.startTime).toISOString();
      const scope = options.collaborationScope ?? 'team';
      if (!options.snapshot) transaction(db, () => {
        for (const [id, username, name] of [
          [ownerId, `owner:${ownerId}`, 'Owner'],
          [agentId, `agent:${agentId}`, this.displayName],
        ] as const) {
          db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status,timezone) VALUES(?,?,?,?,?,'active','UTC')")
            .run(id, username, name, ownerId, at);
        }
        db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES(?,?,'Evaluation','online')").run(nodeId, ownerId);
        db.prepare('INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES(?,?,1)').run(nodeId, ownerId);
        db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,work_mode,collaboration_scope,tool_allowlist_json,created_at,updated_at) VALUES(?,?,?,?,'','global',?,'[\"task_graph\"]',?,?)")
          .run(agentId, ownerId, nodeId, this.displayName, scope, at, at);
        db.prepare("INSERT INTO conversations(id,title,type,owner_id,created_at) VALUES(?,?,'direct',?,?)").run(conversationId, this.displayName, ownerId, at);
        for (const id of [ownerId, agentId]) db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run(conversationId, id);
        if (this.agentKind === 'personal') {
          db.prepare("INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at) VALUES(?,?,?,?,?,1,?,?,?,'active',?)")
            .run(bindingId, ownerId, ownerId, agentId, nodeId, conversationId, this.displayName, bindingId, at);
          db.prepare('INSERT OR REPLACE INTO pa_binding_scopes(binding_id,collaboration_scope) VALUES(?,?)').run(bindingId, scope);
          db.prepare('INSERT INTO pa_policies(binding_id) VALUES(?)').run(bindingId);
        }
        db.prepare('INSERT OR IGNORE INTO pa_node_residencies(node_id,owner_id) VALUES(?,?)').run(nodeId, ownerId);
      }); else transaction(db, () => {
        db.prepare("UPDATE nodes SET status='online',owner_id=? WHERE node_id=?").run(ownerId, nodeId);
        db.prepare('UPDATE agent_profiles SET collaboration_scope=?,node_id=?,tool_allowlist_json=? WHERE agent_id=?')
          .run(scope, nodeId, '["task_graph"]', agentId);
      });
      // A cursor belongs to the querying phase, never to another answer replica.
      db.exec('DELETE FROM agent_work_query_snapshots; DELETE FROM pa_source_reads;');
      const secret = randomUUID();
      this.ctx = { db, dbPath: options.path, publicUrl: 'http://evaluation.invalid', jwtSecret: secret, uploadDir: '',
        identity: createIdentity(db, secret), now: () => this.logicalNowMs } as ImContext;
      this.ctx.messaging = new Messaging(this.ctx);
      this.ctx.gateway = new Gateway(this.ctx);
      this.ctx.personal = new PersonalAgents(this.ctx);
      this.ctx.gateway.work.register(agentId, rootSessionId, nodeId, { scope: 'global_main' });
      this.principal = { node_id: nodeId, owner_id: ownerId, node_epoch: 1 };
      this.agentUserId = this.ctx.messaging.agentUser(agentId).id;
      const loopbackSocket = {
        readyState: 1,
        OPEN: 1,
        bufferedAmount: 0,
        close: () => {},
        send: (raw: string) => {
          if (this.closed || !this.ctx.db.isOpen) return;
          let frame: { type: string; payload?: Record<string, unknown> };
          try { frame = JSON.parse(raw) as { type: string; payload?: Record<string, unknown> }; } catch { return; }
          if (frame.type === 'task.execution.state' || frame.type === 'task.wait.validate') {
            const payload = frame.payload ?? {};
            const command = frame.type;
            queueMicrotask(async () => {
              if (this.closed || !this.ctx.db.isOpen) return;
              try {
                const reply = command === 'task.execution.state'
                  ? await (this.taskRuntimeHooks?.state?.(String(payload.agent_id ?? agentId)) ?? { state: 'idle' as const })
                  : await (this.taskRuntimeHooks?.validateWait?.(payload) ?? {
                    valid: true,
                    checked_at: new Date(this.logicalNowMs).toISOString(),
                  });
                await this.ctx.gateway.handle(this.connection, nodeCommands[command].responseType, {
                  ...reply,
                  request_id: payload.request_id,
                  node_id: nodeId,
                });
              } catch { /* Shutdown or cancelled inspection during teardown. */ }
            });
            return;
          }
          this.gatewayFrameHandler?.({ type: frame.type, payload: frame.payload });
        },
      } as unknown as WebSocket;
      this.connection = {
        socket: loopbackSocket,
        owner_id: ownerId,
        node_id: nodeId,
        node_epoch: 1,
        token: randomUUID(),
        lastSeen: Date.now(),
        agent_lifecycle_v1: true,
        agent_deletion_v1: true,
        pa_deletion_v1: true,
      };
      this.ctx.gateway.nodes.set(nodeId, this.connection);
    } catch (error) { db.close(); throw error; }
  }

  /** Import one arrived segment without replaying the assistant or creating live Inbox work.
   * Args:
   *   session: Original turns and their shared session-level timestamp.
   * Returns:
   *   Stored message IDs in original turn order, for the native trajectory mapping.
   */
  importSession(session: EvaluationHistory['sessions'][number]): string[] {
    return transaction(this.ctx.db, () => session.turns.map(turn => this.insert(turn.role, turn.content, session.timestamp).id));
  }

  /** Store a dialogue turn and the durable version proving its original timestamp.
   * Args:
   *   role: Original participant role.
   *   content: Unmodified message body.
   *   timestamp: Historical UTC instant, never the host's wall clock.
   * Returns:
   *   The ordinary IM message projection.
   */
  append(role: 'user' | 'assistant', content: string, timestamp: number) {
    return transaction(this.ctx.db, () => this.insert(role, content, timestamp));
  }

  /** Advance or set the isolated offline logical clock used by IM task-graph and relay checks. */
  setLogicalNow(timestampMs: number): void {
    if (Number.isFinite(timestampMs)) {
      this.logicalNowMs = timestampMs;
    }
  }

  /** Return the current isolated offline logical clock in epoch milliseconds. */
  getLogicalNow(): number {
    return this.logicalNowMs;
  }

  /** Attach or merge gateway-frame and task-runtime hooks after PA runtime assembly.
   * Args:
   *   hooks: Partial hook overrides; taskRuntimeHooks merges field-by-field so constructor-supplied hooks stay intact.
   */
  attachTaskRuntimeHooks(hooks: {
    onGatewayFrame?: EvaluationChatOptions['onGatewayFrame'];
    taskRuntimeHooks?: EvaluationChatOptions['taskRuntimeHooks'];
  }): void {
    if (hooks.onGatewayFrame !== undefined) {
      this.gatewayFrameHandler = hooks.onGatewayFrame;
    }
    if (hooks.taskRuntimeHooks !== undefined) {
      this.taskRuntimeHooks = {
        ...this.taskRuntimeHooks,
        ...hooks.taskRuntimeHooks,
      };
    }
  }

  /** Persist an owner direct message and matching relay_tasks row so GlobalAgent receipts settle cleanly.
   * Args:
   *   options: Owner message text, logical timestamp, and optional deterministic relay ID.
   * Returns:
   *   RelayInput ready to pass to `GlobalAgent.receive`.
   */
  createOwnerMessageRelay(options: {
    text: string;
    createdAtMs?: number;
    relayTaskId?: string;
  }): RelayInput {
    const timestamp = options.createdAtMs ?? this.logicalNowMs;
    const at = new Date(timestamp).toISOString();
    const relayId = options.relayTaskId ?? `relay_${randomUUID().slice(0, 12)}`;
    return transaction(this.ctx.db, () => {
      const saved = this.insert('user', options.text, timestamp);
      const relayInput: RelayInput = {
        agent_id: this.options.agentId,
        conversation_id: this.options.conversationId,
        relay_task_id: relayId,
        idempotency_key: relayId,
        lifecycle_revision: 1,
        metadata: { conversation_type: 'direct', conversation_title: this.displayName, channel: 'web' },
        message: {
          id: saved.id,
          content: options.text,
          sender_type: 'user',
          sender_user_id: this.options.ownerId,
          sender: { display_name: 'Owner' },
          attachments: [],
          created_at: at,
        },
      };
      this.ctx.db
        .prepare(
          "INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at) VALUES(?,?,?,?,?,?,'sent',?,?)",
        )
        .run(
          relayId,
          saved.id,
          this.options.conversationId,
          this.options.nodeId,
          JSON.stringify(relayInput),
          relayId,
          at,
          at,
        );
      return relayInput;
    });
  }

  /** Persist a participant message in any PA-joined chat and build its matching RelayInput.
   *
   * Args:
   *   options: Target conversation ID, speaker identity, message text, and optional timestamp/relay ID.
   * Returns:
   *   RelayInput ready to pass to `GlobalAgent.receive`.
   */
  createParticipantMessageRelay(options: {
    conversationId: string;
    senderUsername: string;
    senderDisplayName?: string;
    text: string;
    isOwner?: boolean;
    mentionAgent?: boolean;
    createdAtMs?: number;
    relayTaskId?: string;
  }): RelayInput {
    const timestamp = options.createdAtMs ?? this.logicalNowMs;
    const at = new Date(timestamp).toISOString();
    const relayId = options.relayTaskId ?? `relay_${randomUUID().slice(0, 12)}`;
    return transaction(this.ctx.db, () => {
      const conv = one(this.ctx.db, 'SELECT title, type FROM conversations WHERE id=?', options.conversationId);
      if (!conv) {
        throw new Error(`Evaluation conversation not found: ${options.conversationId}`);
      }
      const isOwner =
        options.isOwner === true ||
        options.senderUsername === 'owner' ||
        options.senderUsername === `owner:${this.options.ownerId}`;
      let senderId: string;
      let displayName: string;
      if (isOwner) {
        senderId = this.options.ownerId;
        displayName = options.senderDisplayName ?? 'Owner';
      } else {
        const existing = one(
          this.ctx.db,
          'SELECT id, display_name FROM users WHERE username=?',
          options.senderUsername,
        );
        if (existing?.id) {
          senderId = String(existing.id);
          displayName = options.senderDisplayName ?? String(existing.display_name ?? options.senderUsername);
        } else {
          senderId = `u_ext_${randomUUID().slice(0, 12)}`;
          displayName = options.senderDisplayName ?? options.senderUsername;
          this.ctx.db
            .prepare(
              "INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status,timezone) VALUES(?,?,?,?,?,'active','UTC')",
            )
            .run(senderId, options.senderUsername, displayName, senderId, at);
        }
        this.ctx.db
          .prepare('INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES(?,?)')
          .run(options.conversationId, senderId);
      }
      const convType = String(conv.type ?? 'direct') === 'group' ? 'group' : 'direct';
      const convTitle = String(conv.title ?? options.conversationId);
      const escapedName = this.displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const mentionRe = new RegExp(`@${escapedName}(?=$|[\\s,，。！？:：;；)）\\]】])`, 'i');
      const hasInlineMention = mentionRe.test(options.text);
      const mentioned = options.mentionAgent === true || (convType === 'group' && hasInlineMention);
      const mentionTag = `<mention type="user" target_id="${this.agentUserId}" />`;
      const storedContent = mentioned
        ? hasInlineMention
          ? options.text.replace(mentionRe, mentionTag)
          : `${mentionTag} ${options.text}`
        : options.text;
      const saved = this.ctx.messaging.records.insert(
        options.conversationId,
        senderId,
        'user',
        storedContent,
        [],
        null,
        'completed',
        { created_at: at, timezone: 'UTC', publish: false },
      );
      this.ctx.db
        .prepare("UPDATE conversation_events SET created_at=?,payload_json=json_set(payload_json,'$.created_at',?) WHERE message_id=?")
        .run(at, at, saved.id);
      const relayInput: RelayInput = {
        agent_id: this.options.agentId,
        conversation_id: options.conversationId,
        relay_task_id: relayId,
        idempotency_key: relayId,
        lifecycle_revision: 1,
        metadata: {
          conversation_type: convType,
          conversation_title: convTitle,
          channel: 'web',
          ...(mentioned
            ? {
                mentioned_agent_ids: [this.options.agentId],
                explicit_mentioned_agent_ids: [this.options.agentId],
                addressed_to_agent: true,
              }
            : {}),
        },
        message: {
          id: saved.id,
          content: storedContent,
          sender_type: 'user',
          sender_user_id: senderId,
          sender: { display_name: displayName },
          attachments: [],
          created_at: at,
        },
      };
      this.ctx.db
        .prepare(
          "INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at) VALUES(?,?,?,?,?,?,'sent',?,?)",
        )
        .run(
          relayId,
          saved.id,
          options.conversationId,
          this.options.nodeId,
          JSON.stringify(relayInput),
          relayId,
          at,
          at,
        );
      return relayInput;
    });
  }

  private insert(role: 'user' | 'assistant', content: string, timestamp: number) {
    const at = new Date(timestamp).toISOString();
    const message = this.ctx.messaging.records.insert(this.options.conversationId,
      role === 'user' ? this.options.ownerId : this.agentUserId, role === 'user' ? 'user' : 'agent', content, [], null, 'completed',
      { created_at: at, timezone: 'UTC', publish: false });
    // Import both the message and its event at the historical time. Work.query
    // verifies the matching durable event before exposing a frozen Dreaming read.
    this.ctx.db.prepare("UPDATE conversation_events SET created_at=?,payload_json=json_set(payload_json,'$.created_at',?) WHERE message_id=?")
      .run(at, at, message.id);
    return message;
  }

  /** Query through the same authority, pagination and cutoff checks as the live IM.
   * Args:
   *   args: Product conversation query; caller identity is fixed by this instance.
   * Returns:
   *   The ordinary IM query result, including any continuation cursor.
   */
  query(args: Record<string, unknown>) {
    if (args.action === 'create' || args.action === 'join') throw new Error('Evaluation connects only the existing owner chat');
    return this.ctx.gateway.work.query(this.principal, { ...args, agent_id: this.options.agentId, session_id: this.options.rootSessionId });
  }

  /** Resolve the actual stored PA source policy through the product authority check. */
  sources() {
    if (this.agentKind !== 'personal') return { ok: true, sources: [] };
    return this.ctx.personal!.sources(this.principal, { agent_id: this.options.agentId, action: 'list' });
  }

  /** Read pending security notices for the case's own PA binding. */
  pendingIncidents() {
    if (this.agentKind !== 'personal') return [];
    return this.ctx.personal!.pendingIncidents(this.principal, { agent_id: this.options.agentId });
  }

  /** Synchronize task originals against this case's stored PA authority.
   * Args:
   *   args: Ordinary product cursor and pending-message revalidation request.
   * Returns:
   *   The fixed authority range; dialogue-only datasets have no task originals.
   */
  taskContext(args: Record<string, unknown>) {
    if (this.agentKind !== 'personal') {
      return this.ctx.messaging.syncTaskContext(
        this.options.agentId,
        args.after as number,
        args.through as number | undefined,
        args.limit as number,
        () => true,
        args.pending as string[],
      );
    }
    const personal = this.ctx.personal!;
    const binding = personal.authority(this.principal, { agent_id: this.options.agentId });
    return this.ctx.messaging.syncTaskContext(this.options.agentId, args.after as number, args.through as number | undefined,
      args.limit as number, id => personal.sourceAllowed(binding, id), args.pending as string[]);
  }

  /** Create or reuse an external/observed conversation visible under PA source access rules. */
  createObservedConversation(options: {
    conversationId: string;
    title: string;
    kind?: 'direct' | 'group';
    participants: EvaluationObservedParticipant[];
    admitSource?: boolean;
    includeOwner?: boolean;
    includeAgentParticipant?: boolean;
    createdAtMs?: number;
  }): { conversationId: string } {
    const at = new Date(options.createdAtMs ?? this.logicalNowMs).toISOString();
    const kind = options.kind ?? 'group';
    const includeOwner = options.includeOwner !== false;
    transaction(this.ctx.db, () => {
      const resolvedExternalUserIds: string[] = [];
      for (const participant of options.participants) {
        if (participant.isOwner) continue;
        let user = one(this.ctx.db, 'SELECT id FROM users WHERE username=?', participant.username);
        if (!user) {
          const uid = `u_ext_${randomUUID().slice(0, 12)}`;
          this.ctx.db.prepare(
            "INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status,timezone) VALUES(?,?,?,?,?,'active','UTC')",
          ).run(uid, participant.username, participant.displayName, uid, at);
          user = { id: uid };
        }
        resolvedExternalUserIds.push(String(user.id));
      }
      const chatOwnerId = includeOwner ? this.options.ownerId : (resolvedExternalUserIds[0] ?? this.options.ownerId);
      const existing = one(this.ctx.db, 'SELECT id FROM conversations WHERE id=?', options.conversationId);
      if (!existing) {
        this.ctx.db.prepare(
          "INSERT INTO conversations(id,title,type,owner_id,space_id,creator_id,created_at) VALUES(?,?,?,?,?,?,?)",
        ).run(options.conversationId, options.title, kind, chatOwnerId, 'company:default', chatOwnerId, at);
      }
      if (includeOwner) {
        this.ctx.db.prepare('INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES(?,?)')
          .run(options.conversationId, this.options.ownerId);
      }
      if (options.includeAgentParticipant) {
        this.ctx.db.prepare('INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES(?,?)')
          .run(options.conversationId, this.agentUserId);
      }
      for (const uid of resolvedExternalUserIds) {
        this.ctx.db.prepare('INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES(?,?)')
          .run(options.conversationId, uid);
      }
      if (options.admitSource === false) {
        const policy = one(this.ctx.db, 'SELECT revision,excluded_json FROM pa_policies WHERE binding_id=?', this.options.bindingId);
        if (policy) {
          const excluded = new Set(JSON.parse(String(policy.excluded_json)) as string[]);
          excluded.add(options.conversationId);
          this.ctx.db.prepare('UPDATE pa_policies SET revision=revision+1,excluded_json=? WHERE binding_id=?')
            .run(JSON.stringify([...excluded]), this.options.bindingId);
        }
      }
    });
    return { conversationId: options.conversationId };
  }

  /** Insert an observed message at an exact historical/logical timestamp, optionally suppressing unread wakeups when seeding prior history. */
  seedObservedMessage(options: {
    conversationId: string;
    senderUsername: string;
    content: string;
    createdAtMs: number;
    senderDisplayName?: string;
    taskCards?: TaskCardRef[];
    historical?: boolean;
  }): { messageId: string } {
    const at = new Date(options.createdAtMs).toISOString();
    const sender = options.senderUsername === `owner:${this.options.ownerId}` || options.senderUsername === 'owner'
      ? { id: this.options.ownerId }
      : one(this.ctx.db, 'SELECT id FROM users WHERE username=?', options.senderUsername);
    let senderId = sender?.id ? String(sender.id) : undefined;
    if (!senderId) {
      senderId = `u_ext_${randomUUID().slice(0, 12)}`;
      this.ctx.db.prepare(
        "INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status,timezone) VALUES(?,?,?,?,?,'active','UTC')",
      ).run(senderId, options.senderUsername, options.senderDisplayName ?? options.senderUsername, senderId, at);
      this.ctx.db.prepare('INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES(?,?)')
        .run(options.conversationId, senderId);
    }
    const senderType = senderId === this.agentUserId ? 'agent' : 'user';
    const message = transaction(this.ctx.db, () => {
      const inserted = this.ctx.messaging.records.insert(
        options.conversationId,
        senderId,
        senderType,
        options.content,
        [],
        null,
        'completed',
        { created_at: at, timezone: 'UTC', publish: false, ...(options.taskCards ? { task_cards: options.taskCards } : {}) },
      );
      this.ctx.db.prepare("UPDATE conversation_events SET created_at=?,payload_json=json_set(payload_json,'$.created_at',?) WHERE message_id=?")
        .run(at, at, inserted.id);
      if (options.historical) {
        this.ctx.db.prepare('DELETE FROM pa_source_events WHERE message_id=?').run(inserted.id);
      } else {
        this.ctx.db.prepare('UPDATE pa_source_events SET created_at=? WHERE message_id=?').run(at, inserted.id);
      }
      return inserted;
    });
    if (!options.historical) {
      this.ctx.messaging.wakePersonalForConversation(options.conversationId);
    }
    return { messageId: message.id };
  }

  private readConversationRecipients(conversationId: string): {
    conversationTitle?: string;
    recipientDisplayNames?: string[];
  } {
    const conv = one(this.ctx.db, 'SELECT title FROM conversations WHERE id=?', conversationId);
    const rows = all(
      this.ctx.db,
      `SELECT u.display_name FROM conversation_participants cp
       JOIN users u ON u.id = cp.user_id
       WHERE cp.conversation_id = ? AND cp.user_id NOT IN (?, ?)
       ORDER BY u.display_name`,
      conversationId,
      this.options.ownerId,
      this.agentUserId,
    );
    const names = rows.map(row => String(row.display_name ?? '').trim()).filter(Boolean);
    return {
      ...(conv?.title ? { conversationTitle: String(conv.title) } : {}),
      ...(names.length ? { recipientDisplayNames: names } : {}),
    };
  }

  private readOutboundMessage(messageId: string) {
    return one(
      this.ctx.db,
      `SELECT m.conversation_id, m.content, m.created_at, m.sender_user_id, m.task_cards_json,
              i.source AS interactive_source, i.publication_json AS interactive_publication
       FROM messages m
       LEFT JOIN message_interactive i ON i.message_id = m.id
       WHERE m.id = ?`,
      messageId,
    );
  }

  private buildInteractivePayload(msg: Record<string, unknown> | undefined) {
    if (!msg?.interactive_source) return undefined;
    return {
      source: String(msg.interactive_source),
      ...(msg.interactive_publication ? { publication: JSON.parse(String(msg.interactive_publication)) } : {}),
    };
  }

  private stampMessageTimestamp(messageId: string, timestampMs: number): void {
    const at = new Date(timestampMs).toISOString();
    transaction(this.ctx.db, () => {
      const msg = one(this.ctx.db, 'SELECT conversation_id FROM messages WHERE id=?', messageId);
      this.ctx.db.prepare('UPDATE messages SET created_at=? WHERE id=?').run(at, messageId);
      this.ctx.db.prepare("UPDATE conversation_events SET created_at=?,payload_json=json_set(payload_json,'$.created_at',?) WHERE message_id=?")
        .run(at, at, messageId);
      if (msg?.conversation_id) {
        this.ctx.db
          .prepare('UPDATE conversations SET last_message_at=(SELECT max(created_at) FROM messages WHERE conversation_id=?) WHERE id=?')
          .run(String(msg.conversation_id), String(msg.conversation_id));
      }
    });
  }

  /** Dispatch a node relay RPC directly through IM Gateway and record committed outbound publications.
   *
   * Args:
   *   type: Gateway relay message type (e.g. `agent.message`, `conversation.query`).
   *   payload: Relay payload forwarded to the live IM Gateway handler.
   *   options: Optional logical timestamp override used to backdate replayed outbound messages.
   *
   * Returns:
   *   Gateway response frame `{ type, payload }`.
   */
  async executeRelayCall(
    type: string,
    payload: Record<string, unknown>,
    options?: { timestampMs?: number },
  ): Promise<{ type: string; payload: Record<string, unknown> }> {
    // Synced task-context notices use synthetic `task-context:<msgId>:<agentId>` relay IDs rather
    // than `relay_tasks` rows, so acknowledge them directly to avoid spurious gateway 404 retries.
    if (type === 'node.delivery_receipt' && typeof payload.relay_task_id === 'string' && payload.relay_task_id.startsWith('task-context:')) {
      return { type: 'ack', payload: { relay_task_id: payload.relay_task_id } };
    }
    if (options?.timestampMs !== undefined && Number.isFinite(options.timestampMs)) {
      this.logicalNowMs = options.timestampMs;
    }
    const beforeMsgRowid = type === 'task_graph.command' && options?.timestampMs !== undefined
      ? Number(one(this.ctx.db, 'SELECT coalesce(max(rowid),0) AS r FROM messages')?.r ?? 0)
      : 0;
    const response = await this.ctx.gateway.handle(this.connection, type, {
      ...payload,
      node_id: this.options.nodeId,
    });
    const resPayload = (response.payload ?? {}) as Record<string, unknown>;
    const logicalAt = new Date(options?.timestampMs ?? this.logicalNowMs).toISOString();
    if (type === 'agent.message' && response.type === 'ack') {
      const msgId = typeof resPayload.message_id === 'string' ? resPayload.message_id : undefined;
      if (msgId && options?.timestampMs !== undefined) this.stampMessageTimestamp(msgId, options.timestampMs);
      const msg = msgId ? this.readOutboundMessage(msgId) : undefined;
      const interactive = this.buildInteractivePayload(msg);
      const convId = String(resPayload.conversation_id ?? msg?.conversation_id ?? this.options.conversationId);
      this.outbound.push({
        channel: 'agent.message',
        conversationId: convId,
        target: String(payload.to ?? payload.target ?? ''),
        content: String(msg?.content ?? payload.text ?? payload.content ?? ''),
        asOwner: false,
        messageId: msgId,
        createdAt: String(msg?.created_at ?? logicalAt),
        ...this.readConversationRecipients(convId),
        ...(msg?.task_cards_json ? { taskCards: JSON.parse(String(msg.task_cards_json)) } : {}),
        ...(interactive ? { interactive } : {}),
      });
    } else if (type === 'pa.action.commit' && resPayload.ok === true) {
      const result = (resPayload.result ?? {}) as Record<string, unknown>;
      if (result.state === 'confirmed' && typeof result.message_id === 'string') {
        if (options?.timestampMs !== undefined) this.stampMessageTimestamp(result.message_id, options.timestampMs);
        const msg = this.readOutboundMessage(result.message_id);
        const interactive = this.buildInteractivePayload(msg);
        const convId = String(result.conversation_id ?? msg?.conversation_id ?? '');
        this.outbound.push({
          channel: 'pa.action.commit',
          conversationId: convId,
          target: `conversation:${convId}`,
          content: String(msg?.content ?? ''),
          asOwner: msg?.sender_user_id === this.options.ownerId,
          messageId: result.message_id,
          createdAt: String(msg?.created_at ?? logicalAt),
          ...(convId ? this.readConversationRecipients(convId) : {}),
          ...(msg?.task_cards_json ? { taskCards: JSON.parse(String(msg.task_cards_json)) } : {}),
          ...(interactive ? { interactive } : {}),
        });
      }
    } else if (type === 'task_graph.command' && resPayload.ok === true && ['create', 'apply', 'delete'].includes(String(payload.action ?? ''))) {
      const result = (resPayload.result ?? {}) as Record<string, unknown>;
      if (options?.timestampMs !== undefined) {
        this.backdateTaskGraphMutations(beforeMsgRowid, options.timestampMs, result, (payload.args ?? {}) as Record<string, unknown>);
      }
      this.outbound.push({
        channel: 'task_graph',
        conversationId: String(result.conversation_id ?? this.options.conversationId),
        target: String(result.graph_id ?? ''),
        content: JSON.stringify({ action: payload.action, args: payload.args ?? {}, result }),
        asOwner: false,
        createdAt: logicalAt,
      });
    }
    return { type: response.type, payload: resPayload };
  }

  /** Return all confirmed IM/external/task-graph outbound deliveries observed through this database. */
  outboundMessages(): EvaluationOutboundRecord[] {
    return this.outbound.map(item => ({ ...item }));
  }

  private backdateTaskGraphMutations(
    beforeMsgRowid: number,
    createdAtMs: number,
    result: unknown,
    args: Record<string, unknown>,
  ): void {
    const at = new Date(createdAtMs).toISOString();
    transaction(this.ctx.db, () => {
      const rows = all(this.ctx.db, 'SELECT id, conversation_id, system_notice_json FROM messages WHERE rowid > ?', beforeMsgRowid);
      const touchedConversations = new Set<string>();
      for (const row of rows) {
        if (row.conversation_id) touchedConversations.add(String(row.conversation_id));
        let noticeJson = row.system_notice_json ? String(row.system_notice_json) : null;
        if (noticeJson) {
          try {
            const parsed = JSON.parse(noticeJson) as Record<string, unknown>;
            parsed.event_time = at;
            if (typeof parsed.updated_at === 'string') parsed.updated_at = at;
            if (parsed.human_control && typeof parsed.human_control === 'object') {
              (parsed.human_control as Record<string, unknown>).event_time = at;
            }
            noticeJson = JSON.stringify(parsed);
          } catch { /* Preserve malformed payload verbatim if present. */ }
        }
        this.ctx.db.prepare('UPDATE messages SET created_at=?,system_notice_json=? WHERE id=?').run(at, noticeJson, row.id);
        this.ctx.db
          .prepare("UPDATE conversation_events SET created_at=?,payload_json=json_set(payload_json,'$.created_at',?) WHERE message_id=?")
          .run(at, at, row.id);
      }
      for (const convId of touchedConversations) {
        this.ctx.db
          .prepare('UPDATE conversations SET last_message_at=(SELECT max(created_at) FROM messages WHERE conversation_id=?) WHERE id=?')
          .run(convId, convId);
      }
      const graphId = (result as { graph_id?: string } | undefined)?.graph_id ?? (typeof args.graph_id === 'string' ? args.graph_id : undefined);
      if (graphId) {
        this.ctx.db.prepare('UPDATE task_graphs SET updated_at=? WHERE graph_id=?').run(at, graphId);
      }
    });
  }

  private async executeTaskGraph(
    actor: { kind: 'user'; id: string } | { kind: 'agent'; id: string; node_id: string },
    action: string,
    args: Record<string, unknown>,
    createdAtMs?: number,
  ): Promise<unknown> {
    // Relay frames are emitted during the mutation, before any historical row correction.
    if (createdAtMs !== undefined) this.setLogicalNow(createdAtMs);
    const beforeMsgRowid = createdAtMs !== undefined
      ? Number(one(this.ctx.db, 'SELECT coalesce(max(rowid),0) AS r FROM messages')?.r ?? 0)
      : 0;
    const result = await this.ctx.gateway.tasks.executeChecked(actor, action, args);
    if (createdAtMs !== undefined) {
      this.backdateTaskGraphMutations(beforeMsgRowid, createdAtMs, result, args);
    }
    return result;
  }

  /** Execute a task graph command directly as the authenticated owner user (e.g., closing a proposed card). */
  async taskGraphAsOwner(action: string, args: Record<string, unknown>, createdAtMs?: number): Promise<unknown> {
    return this.executeTaskGraph({ kind: 'user', id: this.options.ownerId }, action, args, createdAtMs);
  }

  /** Execute a task graph command directly as the bound PA (e.g., creating an agent-authored proposed card). */
  async taskGraphAsAgent(action: string, args: Record<string, unknown>, createdAtMs?: number): Promise<unknown> {
    return this.executeTaskGraph({ kind: 'agent', id: this.options.agentId, node_id: this.options.nodeId }, action, args, createdAtMs);
  }

  /** Inspect persisted task graphs visible to the owner (optionally filtered to one conversation). */
  taskGraphSummary(conversationId?: string): unknown {
    const graphs = all(
      this.ctx.db,
      conversationId
        ? 'SELECT graph_id,conversation_id,root_title,revision,document_json,updated_at FROM task_graphs WHERE conversation_id=? ORDER BY updated_at'
        : 'SELECT graph_id,conversation_id,root_title,revision,document_json,updated_at FROM task_graphs ORDER BY updated_at',
      ...(conversationId ? [conversationId] : []),
    );
    return {
      graphs: graphs.map(row => {
        const document = JSON.parse(String(row.document_json)) as {
          root_node_id?: string;
          nodes?: Array<{ id?: string; status?: string }>;
        };
        const rootNode = document.nodes?.find(node => node.id === document.root_node_id);
        return {
          graph_id: row.graph_id,
          conversation_id: row.conversation_id,
          title: row.root_title,
          revision: row.revision,
          status: rootNode?.status ?? 'unknown',
          updated_at: row.updated_at,
          document,
        };
      }),
    };
  }

  /** Make a consistent SQLite snapshot; later answer phases always copy it.
   * Args:
   *   path: New sealed database destination owned by this case.
   */
  async snapshot(path: string): Promise<void> { await backup(this.ctx.db, path); }

  /** Close only this phase's handles; no shared service is involved. */
  close(): void {
    this.closed = true;
    this.ctx.gateway.nodes.delete(this.options.nodeId);
    this.ctx.db.close();
  }
}
