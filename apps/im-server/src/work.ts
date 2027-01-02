import { failWorkSync } from './work-sync-error.js';
import {LiveWork} from './work-progress.js';
import { taskNotice } from './task-context-access.js';
import { agentMessageSources, agentMessageSourcesBatch, paPrincipal } from './pa-principal.js';
import { workHttp } from '@nano/product-contracts/im-work-http';
import {rejectDeletedExecution} from './agent-deletion.js';
import { isRasterImageMime, projectStickerForAgent } from '@nano/product-contracts';
import { lifecycle, requireLifecycle } from './agent-lifecycle.js';
import { projectFailureNoticeForPeerAgent, projectAgentHealthForViewer, readAgentHealth } from './agent-health.js';
import { readAgentStatusSignals } from './agent-status.js';
import { canCollaborateWithAgent, canViewAgentWork, agentAvailable, humanUserSql, ownerAccount } from "./identity.js";
import { isOwnerInternalConversation } from "./collaboration.js";
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from "node:crypto";
import { searchMessages } from "./message-search.js";
import { extractSnippetWindow, SEARCH_SNIPPET_LIMIT } from "./lexical-search.js";
import type { FastifyInstance } from "fastify";
import {
  all,
  chatId,
  one,
  now,
  fail,
  body,
  params,
  query,
  type Row,
  type ImContext,
} from "./context.js";
import { conversationAccess, qualifiedUser } from "./conversation-access.js";
import { listAgentFollowedThreads, setAgentThreadFollow, threadRootOrFail } from "./threads.js";
import { decodeWorkBatch, WorkEventError, type WorkReadyCut, type WorkAppendAck, type WorkSessionFields, formatLocalTime, projectAttachmentAnnotationForAgent, projectChatReplyContext } from "@nano/product-contracts";
import type { Connection } from './gateway.js';
import { pruneWorkSyncRedactions, WorkRecords } from './work-records.js';
import { compactExpiredPaOperations, reclaimSqliteSpace } from './sqlite-maintenance.js';
import type { WorkWindow } from './work-summaries.js';
import type { WorkCatalogFilter, WorkFocus, WorkItemView, WorkItemsPage, WorkTurnView, WorkTurnsPage, WorkView } from './work-record-types.js';
import type { NodeParams } from '@nano/product-contracts/node-rpc';
/** Decode the wire batch before receipt checks or durable projection.
 * Args:
 *   input: Untrusted HTTP/WS body retaining the original event objects.
 * Returns:
 *   A validated batch, or the existing transport error shape.
 */
export function readWorkBatch(input: unknown) {
  try { return decodeWorkBatch(input); }
  catch (error) { if (error instanceof WorkEventError) failWorkSync(400, error.code); throw error; }
}
type WorkProgress = { journal: string; produced: number; pending: boolean; readyAgents?: Map<string, WorkReadyCut> };
type SyncState = 'current' | 'main_only' | 'catching_up' | 'unknown';

function syncState(report: WorkProgress, through: number, root: string): SyncState {
  if (through > report.produced) return 'unknown';
  const cut = report.readyAgents?.get(root);
  if (typeof cut === 'number' && through >= cut) return 'current';
  if (typeof cut === 'object' && through >= cut.main) return 'main_only';
  return report.pending || through < report.produced ? 'catching_up' : 'current';
}

function splitTarget(db: ImContext['db'], raw: unknown): { conversationId?: string; threadRootId?: string } {
  if (typeof raw !== 'string' || !raw) return {};
  if (one(db, 'SELECT id FROM conversations WHERE id=?', raw)) return { conversationId: raw };
  const index = raw.lastIndexOf(':');
  if (index <= 0) return { conversationId: raw };
  const conversationId = raw.slice(0, index);
  const threadRootId = raw.slice(index + 1);
  return { conversationId, threadRootId: threadRootId || undefined };
}

export class Work {
  private static readonly RING_BUFFER_PRUNE_EVENT_THRESHOLD = 64;
  private static readonly RING_BUFFER_PRUNE_INTERVAL_MS = 30_000;
  private readonly progress = new WeakMap<Connection, WorkProgress>();
  // A cursor-only report can settle an earlier read without appending any Work event.
  private readonly waiting = new WeakMap<Connection, Map<string, SyncState>>();
  private readonly ringBufferPruneState = new Map<string, { pendingEvents: number; lastPrunedAt: number; edgeRingBuffer: boolean }>();

  /** Publish newly confirmed scopes to readers of this connection's incomplete records.
   *
   * Args:
   *   connection: Registration active when the authenticated HTTP request began.
   *   report: Producer completeness at the journal cut.
   *   through: Journal position confirmed by this successful request.
   */
  reportProgress(connection: Connection, report: WorkProgress, through: number): void {
    if (this.ctx.gateway.nodes.get(connection.node_id) !== connection || !this.ctx.gateway.valid(connection)) return;
    this.progress.set(connection, report);
    this.live.sync(connection);
    const nowMs = Date.now();
    const notifiedRoots = new Set<string>();
    const waiting = this.waiting.get(connection);
    if (waiting) {
      for (const [root, previous] of waiting) {
        const state = syncState(report, through, root);
        if (state === 'current') waiting.delete(root);
        else waiting.set(root, state);
        if (state !== previous && (state === 'current' || state === 'main_only')) {
          notifiedRoots.add(root);
          this.notifyUpdated(root, connection.node_id, true);
        }
      }
    }
    for (const root of this.records.unknownTurnRootsForNode(connection.node_id)) {
      const state = syncState(report, through, root);
      const closed = this.closeOrphanUnknownTurns({
        root,
        node: connection.node_id,
        currentEpoch: state === 'current' ? connection.node_epoch : undefined,
        nowMs,
      });
      if (closed > 0) {
        if (connection.workEdgeRelay === true || this.ringBufferPruneState.get(root)?.edgeRingBuffer) {
          this.pruneAgentRingBuffer(root, { pruneCompletedNonIndexEvents: true, nowMs });
        }
        if (!notifiedRoots.has(root)) {
          notifiedRoots.add(root);
          this.notifyUpdated(root, connection.node_id, true);
        }
      }
    }
  }

  private closeOrphanUnknownTurns(options: Parameters<WorkRecords['closeOrphanUnknownTurns']>[0]): number {
    const { closedTurns, changedRoots } = this.records.closeOrphanUnknownTurns(options);
    if (closedTurns > 0) {
      for (const root of changedRoots) this.live.refresh(root);
    }
    return closedTurns;
  }

  private recordSyncState(node: string, root: string): SyncState {
    const connection = this.ctx.gateway.nodes.get(node);
    if (!connection || !this.ctx.gateway.valid(connection)) return 'unknown';
    const report = this.progress.get(connection);
    const through = report && one(this.db, 'SELECT through_seq FROM agent_work_journals WHERE node_id=? AND journal_id=?', node, report.journal)?.through_seq;
    const state = report ? syncState(report, through ?? 0, root) : 'unknown';
    if (state !== 'current') {
      let waiting = this.waiting.get(connection);
      if (!waiting) this.waiting.set(connection, waiting = new Map());
      if (!waiting.has(root) || state !== 'main_only') waiting.set(root, state);
    }
    return state;
  }

  private readonly records: WorkRecords;
  readonly live: LiveWork;
  constructor(readonly ctx: ImContext) {
    this.records = new WorkRecords(ctx.db);
    this.live=new LiveWork(ctx,(root,connection,session)=>{
      if (ctx.gateway.nodes.get(connection.node_id)!==connection || this.records.mainSessionId(root)!==session) return false;
      const state=this.recordSyncState(connection.node_id,root);
      return state==='current'||state==='main_only';
    },(root,node)=>this.notifyUpdated(root,node,true));
  }
  disconnect(connection:Connection) { this.live.disconnect(connection); }
  stopTarget(root:string) { return this.live.read(root,true)?.stop_target; }
  agentWait(root:string,session:string,turn:string,viewer:string) {
    return this.live.agentWait(root,session,turn,viewer);
  }
  get db() { return this.ctx.db; }
  register(root: string, session: string, node: string, payload: WorkSessionFields) {
    this.records.register(root, session, node, payload);
  }
  session(root: string, id: string) { return this.records.session(root, id); }
  catalog(root: string, after: string, limit: number, filter: WorkCatalogFilter) {
    return this.records.catalog(root, after, limit, filter);
  }
  items(root: string, session: string, turn: string, after = 0, limit = 100, afterRevision?: number, watermarked = false, preview = false) {
    return this.records.items(root, session, turn, after, limit, afterRevision, watermarked, preview);
  }
  item(root: string, session: string, turn: string, id: string) {
    return this.records.item(root, session, turn, id);
  }
  turns(root: string, session: string, before?: string, limit = 20, summary = false, separate = false, owner=false) {
    const progress=this.live.read(root,owner);
    const page = {...this.records.turns(root, session, before, limit, summary, separate),
      ...(progress?.session_id===session && {progress})};
    if (!separate) return page;
    const agent = one(this.db, "SELECT node_id FROM agent_profiles WHERE agent_id=?", root)!;
    return {...page, catalog: 'separate', ...this.records.linkRevisions(root), revision: this.revision(root), ...this.connection(agent.node_id, root)};
  }
  replyAnchor(root: string, messageId: string) { return this.records.replyAnchor(root, messageId); }
  currentSeqOffset(root: string, node: string, journalId?: string) { return this.records.currentSeqOffset(root, node, journalId); }
  pruneAgentRingBuffer(root: string, options?: Parameters<WorkRecords['pruneAgentRingBuffer']>[1]) {
    const result = this.records.pruneAgentRingBuffer(root, options);
    const prev = this.ringBufferPruneState.get(root);
    this.ringBufferPruneState.set(root, {
      pendingEvents: 0,
      lastPrunedAt: options?.nowMs ?? Date.now(),
      edgeRingBuffer: prev?.edgeRingBuffer ?? false,
    });
    return result;
  }
  /** Consume any pending space-reclamation mark recorded by hot-path ring-buffer pruning. */
  consumeReclaimPending(): boolean {
    return this.records.consumeReclaimPending();
  }
  private shouldPruneRingBuffer(
    root: string,
    deltaEvents: number,
    hasTerminal: boolean,
    nowMs: number,
    edgeRingBufferActive: boolean,
  ): boolean {
    const prev = this.ringBufferPruneState.get(root);
    const edgeRingBuffer = edgeRingBufferActive || (prev?.edgeRingBuffer ?? false);
    if (!edgeRingBuffer) return false;
    const pendingEvents = (prev?.pendingEvents ?? 0) + deltaEvents;
    const lastPrunedAt = prev?.lastPrunedAt ?? 0;
    if (
      hasTerminal
      || pendingEvents >= Work.RING_BUFFER_PRUNE_EVENT_THRESHOLD
      || (prev !== undefined && nowMs - lastPrunedAt >= Work.RING_BUFFER_PRUNE_INTERVAL_MS)
    ) {
      this.ringBufferPruneState.set(root, { pendingEvents, lastPrunedAt, edgeRingBuffer });
      return true;
    }
    this.ringBufferPruneState.set(root, {
      pendingEvents,
      lastPrunedAt: prev ? lastPrunedAt : nowMs,
      edgeRingBuffer,
    });
    return false;
  }
  slimLegacyBatch(maxAgents?: number) { return this.records.slimLegacyBatch(maxAgents); }
  revision(root: string) { return this.records.revision(root); }

  private edgeRelayEnabled(): boolean {
    return process.env.IM_WORK_EDGE_RELAY !== '0';
  }

  private ownerIdForRoot(root: string): string | null {
    const row = one(this.db, 'SELECT owner_id FROM agent_profiles WHERE agent_id=?', root);
    return row ? String(row.owner_id) : null;
  }

  /** Proxy a read-only `node.work.query` RPC to the target node when online and `work_edge_relay`-capable.
   * Maps deleted->410, unauthorized->403, not_found(when current)->404; returns null on offline/timeout/unavailable to fall back to IM skeleton.
   */
  private async queryNodeWork(
    targetNodeId: string,
    root: string,
    paramsInput: NodeParams<'node.work.query'> extends infer U
      ? U extends unknown ? Omit<U, 'agent_id' | 'owner_id' | 'im_seq_offset'> : never
      : never,
    options: { failOnNotFound?: 'item' | 'turn' } = {},
  ): Promise<Record<string, unknown> | null> {
    if (!this.edgeRelayEnabled()) return null;
    const conn = this.ctx.gateway.nodes.get(targetNodeId);
    if (!conn || !this.ctx.gateway.valid(conn) || conn.workEdgeRelay !== true) return null;
    const ownerId = this.ownerIdForRoot(root);
    if (!ownerId) return null;
    const progressJournal = this.progress.get(conn)?.journal;
    const imSeqOffset = this.currentSeqOffset(root, targetNodeId, progressJournal);
    let reply: { ok: true; data: Record<string, unknown> } | { ok: false; error: 'deleted' | 'not_found' | 'unauthorized' | 'unavailable' };
    try {
      reply = await this.ctx.gateway.request(targetNodeId, 'node.work.query', {
        ...(paramsInput as NodeParams<'node.work.query'>),
        agent_id: root,
        owner_id: ownerId,
        im_seq_offset: imSeqOffset,
      });
    } catch {
      return null;
    }
    if (!reply.ok) {
      if (reply.error === 'deleted') fail(410, 'agent_execution_deleted');
      if (reply.error === 'unauthorized') fail(403, 'scope_not_allowed');
      if (reply.error === 'not_found' && options.failOnNotFound && this.recordSyncState(targetNodeId, root) === 'current') {
        fail(404, options.failOnNotFound === 'item' ? 'work_item_not_found' : 'work_turn_not_found');
      }
      return null;
    }
    return reply.data;
  }

  private enrichNodeTurn(root: string, raw: Record<string, unknown>, includeLink = true): WorkTurnView {
    const turn = raw as unknown as WorkTurnView;
    const scope = typeof turn.scope === 'string' && turn.scope ? turn.scope : 'global_main';
    const items = Array.isArray(turn.items)
      ? this.records.enrichNodeItems(root, turn.session_id, turn.turn_id, scope, turn.items, includeLink)
      : [];
    return { ...turn, scope, items };
  }

  async itemOnline(root: string, sessionId: string, turnId: string, itemId: string): Promise<WorkItemView> {
    const registered = this.session(root, sessionId);
    const data = await this.queryNodeWork(
      registered.node_id,
      root,
      { action: 'item', session_id: sessionId, turn_id: turnId, item_id: itemId },
      { failOnNotFound: 'item' },
    );
    if (data && typeof data.item_id === 'string') {
      return this.records.enrichNodeItem(root, sessionId, turnId, registered.scope, data as unknown as WorkItemView, true);
    }
    const fallback = this.item(root, sessionId, turnId, itemId);
    const offline = !this.ctx.gateway.isOnline(registered.node_id);
    return offline || fallback.offline_detail_omitted ? { ...fallback, detail_source: 'im_skeleton' } : fallback;
  }

  async itemsOnline(
    root: string,
    sessionId: string,
    turnId: string,
    after = 0,
    limit = 100,
    afterRevision?: number,
    watermarked = false,
    preview = false,
  ): Promise<WorkItemsPage> {
    const registered = this.session(root, sessionId);
    const data = await this.queryNodeWork(registered.node_id, root, {
      action: 'items',
      session_id: sessionId,
      turn_id: turnId,
      ...(afterRevision !== undefined ? { after_revision: afterRevision } : after > 0 ? { after_seq: after } : {}),
      limit,
      view_mode: preview ? 'preview' : 'full',
    });
    if (data && Array.isArray(data.items)) {
      const items = this.records.enrichNodeItems(
        root,
        sessionId,
        turnId,
        registered.scope,
        data.items as WorkItemView[],
        watermarked || afterRevision !== undefined,
      );
      const revision = typeof data.revision === 'number' ? data.revision : undefined;
      return {
        ...(watermarked || afterRevision !== undefined ? { revision: revision ?? 0 } : {}),
        items,
        next_cursor: typeof data.next_cursor === 'string' ? data.next_cursor : null,
        detail_source: 'node',
      };
    }
    const fallback = this.items(root, sessionId, turnId, after, limit, afterRevision, watermarked, preview);
    const offline = !this.ctx.gateway.isOnline(registered.node_id);
    return offline || fallback.items.some(i => i.offline_detail_omitted) ? { ...fallback, detail_source: 'im_skeleton' } : fallback;
  }

  async controlsOnline(root: string, sessionId: string, after = 0, limit = 20): Promise<WorkItemsPage> {
    const registered = this.session(root, sessionId);
    const data = await this.queryNodeWork(registered.node_id, root, {
      action: 'controls',
      session_id: sessionId,
      ...(after > 0 ? { after_seq: after } : {}),
      limit,
    });
    if (data && Array.isArray(data.items)) {
      const items = this.records.enrichNodeItems(
        root,
        sessionId,
        '',
        registered.scope,
        data.items as WorkItemView[],
        false,
      );
      return {
        items,
        next_cursor: typeof data.next_cursor === 'string' ? data.next_cursor : null,
        detail_source: 'node',
      };
    }
    const fallback = this.items(root, sessionId, '', after, limit);
    return !this.ctx.gateway.isOnline(registered.node_id) ? { ...fallback, detail_source: 'im_skeleton' } : fallback;
  }

  async executionFocusOnline(root: string, sessionId: string, turnId: string): Promise<WorkFocus> {
    const registered = this.session(root, sessionId);
    const data = await this.queryNodeWork(
      registered.node_id,
      root,
      { action: 'turn', session_id: sessionId, turn_id: turnId },
      { failOnNotFound: 'turn' },
    );
    if (data && data.turn && typeof data.turn === 'object') {
      return {
        turn: this.enrichNodeTurn(root, data.turn as Record<string, unknown>, true),
        newer_turn_id: typeof data.newer_turn_id === 'string' ? data.newer_turn_id : null,
        older_turn_id: typeof data.older_turn_id === 'string' ? data.older_turn_id : null,
        detail_source: 'node',
      };
    }
    const fallback = this.executionFocus(root, sessionId, turnId);
    return !this.ctx.gateway.isOnline(registered.node_id) ? { ...fallback, detail_source: 'im_skeleton' } : fallback;
  }

  async focusOnline(root: string, messageId: string, separate = false): Promise<WorkFocus | null> {
    const anchor = this.replyAnchor(root, messageId);
    const agentNode = one(this.db, 'SELECT node_id FROM agent_profiles WHERE agent_id=?', root)?.node_id as string | undefined;
    const targetNodeId = anchor?.node_id ?? agentNode;
    if (targetNodeId) {
      const data = await this.queryNodeWork(targetNodeId, root, {
        action: 'focus',
        message_id: messageId,
        ...(anchor ? { session_id: anchor.session_id, turn_id: anchor.turn_id } : {}),
        catalog: separate ? 'separate' : 'inline',
      });
      if (data && data.focus && typeof data.focus === 'object') {
        const focusObj = data.focus as Record<string, unknown>;
        if (focusObj.turn && typeof focusObj.turn === 'object') {
          return {
            turn: this.enrichNodeTurn(root, focusObj.turn as Record<string, unknown>, true),
            newer_turn_id: typeof focusObj.newer_turn_id === 'string' ? focusObj.newer_turn_id : null,
            older_turn_id: typeof focusObj.older_turn_id === 'string' ? focusObj.older_turn_id : null,
            detail_source: 'node',
          };
        }
      }
    }
    const fallback = this.focus(root, messageId, separate);
    return fallback && targetNodeId && !this.ctx.gateway.isOnline(targetNodeId) ? { ...fallback, detail_source: 'im_skeleton' } : fallback;
  }

  async turnsOnline(
    root: string,
    sessionId: string,
    before?: string,
    limit = 20,
    summary = false,
    separate = false,
    owner = false,
  ) {
    const registered = this.session(root, sessionId);
    const data = await this.queryNodeWork(registered.node_id, root, {
      action: 'turns',
      session_id: sessionId,
      ...(before ? { before_turn: before } : {}),
      limit,
      view_mode: summary ? 'summary' : 'full',
      catalog: separate ? 'separate' : 'inline',
    });
    if (data && Array.isArray(data.turns)) {
      const progress = this.live.read(root, owner);
      const turns = (data.turns as Record<string, unknown>[]).map(t => this.enrichNodeTurn(root, t, true));
      const control_items = separate
        ? []
        : Array.isArray(data.control_items)
          ? this.records.enrichNodeItems(root, sessionId, '', registered.scope, data.control_items as WorkItemView[], false)
          : [];
      // If an online node does not carry an IM-historical session (e.g. uploaded historical journal or rebuilt disk), fall back to IM rows.
      if (!before && turns.length === 0 && control_items.length === 0) {
        const imFallback = this.turns(root, sessionId, before, limit, summary, separate, owner);
        if (imFallback.turns.length > 0 || imFallback.control_items.length > 0) return imFallback;
      }
      const page: WorkTurnsPage & { progress?: unknown } = {
        turns,
        control_items,
        next_cursor: typeof data.next_cursor === 'string' ? data.next_cursor : null,
        next_turn_id: typeof data.next_turn_id === 'string' ? data.next_turn_id : null,
        detail_source: 'node',
        ...(progress?.session_id === sessionId && { progress }),
      };
      if (!separate) return page;
      const agent = one(this.db, 'SELECT node_id FROM agent_profiles WHERE agent_id=?', root)!;
      return {
        ...page,
        catalog: 'separate' as const,
        ...this.records.linkRevisions(root),
        revision: this.revision(root),
        ...this.connection(agent.node_id, root),
      };
    }
    const fallback = this.turns(root, sessionId, before, limit, summary, separate, owner);
    return !this.ctx.gateway.isOnline(registered.node_id) ? { ...fallback, detail_source: 'im_skeleton' as const } : fallback;
  }

  async viewOnline(
    root: string,
    before?: string,
    limit = 20,
    summary = false,
    messageId?: string,
    separate = false,
    combinedBefore?: number,
    isOwner = false,
  ): Promise<WorkView> {
    const mainId = this.records.mainSessionId(root);
    const mainSession = mainId ? this.session(root, mainId) : undefined;
    const anchor = messageId ? this.replyAnchor(root, messageId) : null;
    const agent = one(this.db, 'SELECT node_id FROM agent_profiles WHERE agent_id=?', root);
    // Always route `view` to the node owning `mainId` (never `anchor.node_id` after pa_restore migration).
    const targetNodeId = mainSession?.node_id ?? (agent?.node_id as string | undefined);
    if (targetNodeId) {
      const data = await this.queryNodeWork(targetNodeId, root, {
        action: 'view',
        ...(mainId ? { session_id: mainId } : {}),
        ...(messageId ? { message_id: messageId } : {}),
        ...(before ? { before_turn: before } : {}),
        ...(combinedBefore !== undefined && combinedBefore < Number.MAX_SAFE_INTEGER ? { before_seq: combinedBefore } : {}),
        timeline: combinedBefore !== undefined ? 'combined' : 'main',
        limit,
        view_mode: summary ? 'summary' : 'full',
        catalog: separate ? 'separate' : 'inline',
      });
      if (data && Array.isArray(data.turns)) {
        // Overlay IM-authoritative connection, sync, health, lifecycle, progress, runtime, and execution catalog metadata.
        const imBase = this.view(root, undefined, 1, true, messageId, separate, combinedBefore !== undefined ? Number.MAX_SAFE_INTEGER : undefined, isOwner);
        const turns = (data.turns as Record<string, unknown>[]).map(t => this.enrichNodeTurn(root, t, true));
        const resolvedMainId = typeof data.main_session_id === 'string' ? data.main_session_id : imBase.main_session_id;
        const control_items = separate
          ? []
          : Array.isArray(data.control_items) && resolvedMainId
            ? this.records.enrichNodeItems(root, resolvedMainId, '', 'global_main', data.control_items as WorkItemView[], false)
            : imBase.control_items;
        // Fall back to IM when the online node has no local turns for an IM-retained session.
        if (!before && combinedBefore === undefined && turns.length === 0 && control_items.length === 0 && imBase.turns.length > 0) {
          return this.view(root, before, limit, summary, messageId, separate, combinedBefore, isOwner);
        }
        const nodeFocus = data.focus && typeof data.focus === 'object'
          ? (data.focus as { session_id: string; turn_id: string })
          : anchor ? { session_id: anchor.session_id, turn_id: anchor.turn_id } : imBase.focus;
        const nodeUsage = data.latest_main_usage && typeof data.latest_main_usage === 'object'
          ? (data.latest_main_usage as WorkView['latest_main_usage'])
          : imBase.latest_main_usage;
        return {
          ...imBase,
          main_session_id: resolvedMainId,
          turns,
          control_items,
          next_cursor: typeof data.next_cursor === 'string' ? data.next_cursor : null,
          next_turn_id: typeof data.next_turn_id === 'string' ? data.next_turn_id : null,
          ...(combinedBefore !== undefined ? { next_turn_seq: typeof data.next_turn_seq === 'number' ? data.next_turn_seq : null } : {}),
          ...(messageId ? { focus: nodeFocus ?? null } : {}),
          latest_main_usage: nodeUsage,
          detail_source: 'node',
        };
      }
    }
    const fallback = this.view(root, before, limit, summary, messageId, separate, combinedBefore, isOwner);
    return targetNodeId && !this.ctx.gateway.isOnline(targetNodeId) ? { ...fallback, detail_source: 'im_skeleton' } : fallback;
  }
  executionFocus(root: string, session: string, turn: string) { return this.records.executionFocus(root, session, turn); }
  focus(root: string, messageId: string, separate = false) { return this.records.focus(root, messageId, separate); }
  append(node: string, input: unknown, historical = false, connection?: Connection): WorkAppendAck {
    const batch = readWorkBatch(input);
    // HTTP also carries the live journal. Only the same authenticated
    // registration can establish a lower bound for live observations.
    const liveSince = connection && this.ctx.gateway.nodes.get(node) === connection ? connection.connectedAt : undefined;
    const edgeRelay = connection?.workEdgeRelay === true;
    const {ack, appliedRoots, appliedCountsByRoot, terminalRoots, changedChats, appliedEvents} = this.records.append(node, batch, historical, liveSince, edgeRelay);
    for (const chat of changedChats) this.ctx.messaging.event(chat, null, 'message.receipts_changed', {});
    for (const event of appliedEvents) this.ctx.usageFacts?.work(node, batch.journal_id, event);
    const edgeRingBufferActive = edgeRelay || batch.events.some(event => event.skeleton === true);
    const nowMs = Date.now();
    for (const root of appliedRoots) {
      // Run IM ring-buffer pruning strictly AFTER usageFacts.work() for edge-relay/skeleton agents,
      // coalesced per root so mid-turn delta batches do not trigger a full prune on every append().
      // Legacy non-work_edge_relay nodes keep full IM history until upgraded (handled by background slimming if opted in).
      if (
        this.shouldPruneRingBuffer(
          root,
          appliedCountsByRoot.get(root) ?? 0,
          terminalRoots.has(root),
          nowMs,
          edgeRingBufferActive,
        )
      ) {
        this.pruneAgentRingBuffer(root, { pruneCompletedNonIndexEvents: true, nowMs });
      }
      this.live.refresh(root);
      this.notifyUpdated(root, node);
    }
    return ack;
  }
  private notifyUpdated(root: string, node: string, readinessChanged = false) {
    const connected = Array.from(this.ctx.gateway.browsers, browser => browser.userId);
    if (!connected.length) return;
    const profile = one(this.db, "SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=? AND is_stale=0", root, node);
    if (!profile) return;
    const users = all(this.db,
      `SELECT u.* FROM users u WHERE u.id IN (SELECT value FROM json_each(?))
       AND u.membership_status='active' AND ${humanUserSql('u')}`, JSON.stringify(connected),
    ).filter(u => canViewAgentWork(this.db, u, profile)).map(u => u.id);
    this.ctx.gateway.broadcast(users, {
      op: "event", event_type: "agent.work.updated",
      data: { agent_id: root, revision: this.revision(root), ...(readinessChanged && {readiness_changed: true}) },
    });
  }
  private connection(node: string, root: string, state = this.recordSyncState(node, root)) {
    return {
      node_connection_state: this.ctx.gateway.isOnline(node) ? 'online' as const : 'offline' as const,
      record_sync_state: state === 'main_only' ? 'catching_up' as const : state,
    };
  }
  view(root: string, before?: string, limit = 20, summary = false, messageId?: string, separate = false, combinedBefore?: number, isOwner = false): WorkView {
    const agentRow = one(this.db, 'SELECT node_id FROM agent_profiles WHERE agent_id=?', root);
    let precomputedNode: string | undefined;
    let precomputedState: SyncState | undefined;
    if (agentRow?.node_id) {
      precomputedNode = String(agentRow.node_id);
      precomputedState = this.recordSyncState(precomputedNode, root);
      const conn = this.ctx.gateway.nodes.get(precomputedNode);
      const closed = this.closeOrphanUnknownTurns({
        root,
        node: precomputedNode,
        currentEpoch: precomputedState === 'current' && conn && this.ctx.gateway.valid(conn) ? conn.node_epoch : undefined,
      });
      if (closed > 0) this.notifyUpdated(root, precomputedNode, true);
    }
    const {node_id, ...view} = this.records.view(root, before, limit, summary, messageId, separate, combinedBefore);
    const connection = this.connection(node_id, root, node_id === precomputedNode ? precomputedState : undefined);
    const signals = readAgentStatusSignals(this.db, root);
    const health = projectAgentHealthForViewer(readAgentHealth(this.db, root), isOwner);
    return {...view, ...connection, progress:this.live.read(root,isOwner),
      lifecycle_disabled: signals.lifecycle_disabled,
      lifecycle_stopping: signals.lifecycle_stopping,
      ...(health ? { health } : {}),
      main_execution: connection.node_connection_state === 'offline' && ['running', 'waiting_permission'].includes(view.main_execution) ? 'unknown' : view.main_execution,
    };
  }
  /** Read activity without materializing the main timeline or catalog. */
  activity(root: string, node: string, after: string, limit: number, isOwner = false) {
    const state = this.recordSyncState(node, root);
    const connection = this.connection(node, root, state);
    const online = connection.node_connection_state === 'online';
    const conn = this.ctx.gateway.nodes.get(node);
    const closed = this.closeOrphanUnknownTurns({
      root,
      node,
      currentEpoch: online && state === 'current' && conn && this.ctx.gateway.valid(conn) ? conn.node_epoch : undefined,
    });
    if (closed > 0) this.notifyUpdated(root, node, true);
    const main = this.records.mainSessionId(root);
    const health = projectAgentHealthForViewer(readAgentHealth(this.db, root), isOwner);
    const signals = readAgentStatusSignals(this.db, root);
    return {...connection, revision: this.revision(root), main_session_id: main, progress:this.live.read(root,isOwner),
      lifecycle_disabled: signals.lifecycle_disabled,
      lifecycle_stopping: signals.lifecycle_stopping,
      ...(health ? { health } : {}),
      ...this.records.summaries.activity(root, main,
        online && state === 'current', after, limit, online && (state === 'current' || state === 'main_only'))};
  }

  /** Read the delegation window under the same Agent scope as Work records. */
  delegation(root: string, node: string, window: WorkWindow, until: string, after: string, limit: number) {
    const connection = this.connection(node, root);
    const main = this.records.mainSessionId(root);
    return {...connection, revision: this.revision(root), main_session_id: main,
      ...this.records.summaries.delegation(root, main, window, until, after, limit)};
  }

  private memberExecutionNode(viewer: Row | undefined, agentId: string) {
    const peer = one(this.db, `
      SELECT ap.*, n.alias, n.node_name,
        EXISTS(SELECT 1 FROM personal_agent_bindings p WHERE p.agent_id=ap.agent_id) AS personal
      FROM agent_profiles ap
      JOIN nodes n ON n.node_id=ap.node_id AND n.owner_id=ap.owner_id
      WHERE ap.agent_id=?
    `, agentId);
    if (!peer || !agentAvailable(this.db, peer)) return;
    if (peer.owner_id !== viewer?.owner_id && (peer.personal || !canCollaborateWithAgent(this.db, viewer, peer))) {
      return;
    }
    const name = peer.alias?.trim() || peer.node_name?.trim();
    return {
      id: peer.node_id,
      ...(name && name !== peer.node_id ? { name } : {}),
    };
  }

  query(c: Row, p: Row): Row {
    if (p.keywords !== undefined && (p.query !== undefined || p.keyword !== undefined)) fail(400, 'invalid_arguments');
    if (p.keywords !== undefined && (!Array.isArray(p.keywords) || p.keywords.some((v: unknown) => typeof v !== 'string'))) fail(400, 'invalid_arguments');
    const keywords: string[] | undefined = p.keywords === undefined ? undefined : [...new Set<string>(p.keywords.map((v: string) => v.trim().replace(/[A-Z]/g, letter => letter.toLowerCase())).filter(Boolean))];
    p={...p,query:p.keyword??p.query};
    let alternates: string[] | undefined;
    if (p.alternates !== undefined) {
      if (p.action !== 'search' || typeof p.query !== 'string' || !p.query.trim() || p.keywords !== undefined || p.around_message_id) {
        fail(400, 'invalid_arguments');
      }
      if (!Array.isArray(p.alternates) || p.alternates.some((v: unknown) => typeof v !== 'string' || !v.trim())) {
        fail(400, 'invalid_arguments');
      }
      const seenAlt = new Set<string>();
      const deduped: string[] = [];
      for (const raw of p.alternates as string[]) {
        const trimmed = raw.trim();
        const key = trimmed.toLowerCase();
        if (seenAlt.has(key)) continue;
        seenAlt.add(key);
        deduped.push(trimmed);
      }
      if (deduped.length > 6) fail(400, 'invalid_arguments');
      alternates = deduped;
    }
    const memory = p.memory_cutoff !== undefined;
    if (memory && (!['info', 'read', 'search'].includes(p.action) || typeof p.target !== 'string' || !p.target ||
      typeof p.memory_cutoff !== 'number' || !Number.isFinite(p.memory_cutoff) || typeof p.memory_after !== 'number' ||
      !Number.isFinite(p.memory_after) || p.memory_after > p.memory_cutoff)) fail(400, 'invalid_memory_range');
    if(p.message_id&&!p.target)p={...p,target:one(this.db,'SELECT conversation_id FROM messages WHERE id=?',p.message_id)?.conversation_id};
    const agent = one(
        this.db,
        "SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=? AND is_stale=0",
        p.agent_id,
        c.node_id,
      );
    if (!agent || !agentAvailable(this.db, agent)) fail(403, "scope_not_allowed");
    // Single-thread sessions live on their node, not in the global Work journal.
    // PA queries additionally intersect owner participation with current source access.
    if (agent.work_mode === "global") {
      const session = this.session(p.agent_id, p.session_id);
      if (session.node_id !== c.node_id || session.scope !== "global_main" || session.retired)
        fail(403, "scope_not_allowed");
    }
    const limit = p.limit ?? 20;
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50 ||
      !["list", "read", "search", "info", "describe", "resolve_target", "create", "join", "thread_list", "thread_follow", "thread_unfollow"].includes(p.action)
    )
      fail(400, "invalid_arguments");
    const personal = one(this.db,"SELECT * FROM personal_agent_bindings WHERE agent_id=?",p.agent_id);
    if(personal) this.ctx.personal!.authority(c,p);
    const s = this.ctx.messaging,
      readerId = s.agentUser(p.agent_id).id,
      uid = personal?.owner_user_id ?? readerId,
      sourceAllowed = (id:string) => !personal || this.ctx.personal!.sourceAllowed(personal,id);
    const scope = p.scope ?? "joined";
    if (!["joined", "public"].includes(scope)) fail(400, "invalid scope");
    // Targeted reads validate their own access; only discovery needs every chat.
    let listedConversations: Row[] | undefined;
    const conversations = () => listedConversations ??= personal ? this.ctx.personal!.sourceConversations(personal,scope,readerId).filter(r=>!r.excluded) : s.conversations(uid,scope,{includeHidden:true});
    const viewerFor=(id:string)=>personal
      ? (conversationAccess(this.db,id,readerId)?.is_member || !conversationAccess(this.db,id,uid) ? readerId : uid)
      : uid;
    const user = qualifiedUser(this.db,uid);
    if (!user) fail(403,"scope_not_allowed");
    if (p.action === "resolve_target") {
      if (typeof p.target !== "string" || !p.target.trim()) fail(400, "invalid_arguments");
      const allowCreate = p.create === true;
      if(personal) {
        const rawTarget = p.target.trim();
        // Explicit addresses for PA-authored sends must never match a title or display name.
        if (allowCreate && rawTarget.startsWith("user:")) {
          try {
            return { target: s.resolveTarget(p.agent_id, rawTarget, true) };
          } catch (error) {
            // conversation.query forwards only Error.message to the PA.
            if ((error as { detail?: { code?: string } }).detail?.code === "collaboration_scope_restricted") {
              fail(403, "collaboration_scope_restricted");
            }
            throw error;
          }
        }
        const target = rawTarget.replace(/^(conversation|user|agent):/, "");
        const isPrivatePa = (agent.collaboration_scope ?? "team") === "owner_only";
        if ([personal.owner_id, personal.owner_user_id, personal.conversation_id].includes(target)) {
          return { target: personal.conversation_id };
        }
        const sameOwnerAgent = one(
          this.db,
          `SELECT ap.agent_id, u.id AS user_id FROM agent_profiles ap JOIN users u ON u.username='agent:'||ap.agent_id
           WHERE ap.owner_id=? AND ap.is_stale=0 AND ap.agent_id!=?
             AND (ap.agent_id=? OR u.id=? OR ap.display_name=?)`,
          personal.owner_id,
          personal.agent_id,
          target,
          target,
          target,
        );
        if (sameOwnerAgent && agentAvailable(this.db, one(this.db, "SELECT * FROM agent_profiles WHERE agent_id=?", sameOwnerAgent.agent_id))) {
          return { target: s.resolveTarget(p.agent_id, `agent:${sameOwnerAgent.agent_id}`, allowCreate) ?? null };
        }
        const matches=conversations().filter(r=>r.id===target || r.title===target || (r.type==="direct" && s.members(r.id).some(u=>u.id===target || u.display_name===target || u.username===`agent:${target}`)));
        // A PA can observe its owner's DMs. Addressing a peer from the PA account needs its own DM.
        const resolvedMatches = matches.length > 1 || (allowCreate && matches[0]?.type === 'direct' && matches[0].id !== target)
          ? matches.filter(r => Boolean(conversationAccess(this.db, r.id, readerId)?.is_member))
          : matches;
        if (resolvedMatches.length === 1) {
          const matchedId = resolvedMatches[0]!.id;
          if (isPrivatePa && !this.ctx.personal!.ownerOrInternalDestination(personal, matchedId)) {
            fail(403, "collaboration_scope_restricted");
          }
          return { target: matchedId };
        }
        if (isPrivatePa) {
          const externalChat = one(this.db, "SELECT id FROM conversations WHERE id=?", target);
          const externalUser = one(
            this.db,
            `SELECT u.id, u.owner_id, ap.owner_id AS agent_owner_id FROM users u
             LEFT JOIN agent_profiles ap ON u.username='agent:'||ap.agent_id
             WHERE (u.id=? OR u.display_name=? OR u.username=? OR ap.agent_id=?)`,
            target,
            target,
            target,
            target,
          );
          if (externalChat || (externalUser && (externalUser.agent_owner_id ?? externalUser.owner_id) !== personal.owner_id)) {
            fail(403, "collaboration_scope_restricted");
          }
        }
        if (!isPrivatePa && allowCreate) {
          try {
            return { target: s.resolveTarget(p.agent_id, rawTarget, true) ?? null };
          } catch {
            return { target: null };
          }
        }
        return {target:null};
      }
      return { target: s.resolveTarget(p.agent_id, p.target, allowCreate) ?? null };
    }
    if (p.action === "create") {
      if (p.type && p.type !== "group") fail(400,"Only group creation is supported here");
      const created = s.createConversation({...qualifiedUser(this.db,s.agentUser(p.agent_id).id),kind:"agent"},{title:p.title,type:"group",visibility:p.visibility,participant_ids:p.participant_ids ?? []});
      return {target:created.id,name:created.title,conversation:created};
    }
    if (p.action === "join") {
      const joined = s.joinConversation(s.agentUser(p.agent_id).id,p.target);
      return {target:joined.id,name:joined.title,conversation:joined};
    }
    if (p.action === "thread_follow" || p.action === "thread_unfollow") {
      const { conversationId, threadRootId } = splitTarget(this.db, p.target);
      if (!conversationId || !threadRootId) fail(400, "invalid_arguments");
      if (!sourceAllowed(conversationId) || !conversationAccess(this.db, conversationId, viewerFor(conversationId)))
        fail(404, "target_not_accessible");
      const conv = s.conversation(conversationId, viewerFor(conversationId), readerId);
      const writableMember = Boolean(conv.is_member && conv.can_write);
      if (!writableMember && !personal) fail(403, "not_a_writable_member");
      const reason = typeof p.reason === "string" && p.reason.trim() ? p.reason.trim().slice(0, 200) : undefined;
      const result = setAgentThreadFollow(this.db, conversationId, threadRootId, readerId, p.action === "thread_follow");
      if (p.action === "thread_unfollow" && result.changed && writableMember) {
        let system = one(this.db, "SELECT * FROM users WHERE username='system'");
        if (!system) {
          const systemId = chatId("u_");
          this.db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at) VALUES(?,?,?,?,?)").run(systemId, "system", "System", systemId, now());
          system = one(this.db, "SELECT * FROM users WHERE id=?", systemId);
        }
        const displayName = String(agent.display_name || agent.agent_id);
        // PA threads(unfollow) bypasses outbound disclosure review, so omit free-text reason in public notices.
        const publicReason = personal ? undefined : reason;
        const noticeText = `@${displayName} 已取消关注此话题${publicReason ? `（${publicReason}）` : ""}，后续不再自动接收回复；需要时可 @ 提及再次唤醒。`;
        s.insertMessage(conversationId, system!.id, "system", noticeText, [], null, "completed", {
          thread_root_id: threadRootId,
          skipThreadDelivery: true,
          system_notice: { kind: "thread_unfollowed", agent_id: p.agent_id, agent_display_name: displayName, ...(publicReason ? { reason: publicReason } : {}) },
        });
      }
      return { target: result.target, following: result.following, ...(p.action === "thread_unfollow" && reason ? { reason } : {}) };
    }
    const members = (id: string) =>
      s.members(id).map((u) => ({
        id: u.id,
        name: u.display_name,
        kind: u.username.startsWith("agent:") ? "agent" : "user",
        ...(u.username.startsWith("agent:") ? { agent_id: u.username.slice(6) } : {}),
      }));
    // An owner's read view may outlive the PA's own access, even for a retained channel member.
    const senderAccess = (chat: Row) => {
      const access = personal && !memory ? conversationAccess(this.db, chat.id, readerId) : chat;
      return { is_member: access?.is_member ?? false, can_write: access?.can_write ?? false };
    };
    if (p.action === "describe")
      return {
        conversations: (p.targets ?? []).filter((id:string)=>sourceAllowed(id)&&!!conversationAccess(this.db,id,viewerFor(id))).map((id:string)=>s.conversation(id,viewerFor(id),readerId))
          .map((r: Row) => ({
            target: r.id,
            name: r.title,
            kind: r.type,
            channel: r.external_source ?? "web",
            participants: members(r.id),
          })),
      };
    const { conversationId: baseTarget, threadRootId: targetThreadRoot } = splitTarget(this.db, p.target);
    const effectiveThreadRoot = targetThreadRoot ?? (typeof p.thread_root_message_id === "string" ? p.thread_root_message_id : undefined);
    const target = baseTarget && sourceAllowed(baseTarget) && conversationAccess(this.db,baseTarget,viewerFor(baseTarget)) ? s.conversation(baseTarget,viewerFor(baseTarget),readerId) : undefined;
    if (p.sort !== undefined && !['relevance', 'recent'].includes(p.sort)) fail(400, 'invalid_arguments');
    if (p.sender_source_id && (!baseTarget || !target?.external_source || p.participant_id)) fail(400, 'invalid_arguments');
    if (p.around_message_id && (p.action !== 'read' || !baseTarget || p.message_id || p.query || p.keywords || p.before || p.after || p.participant_id || p.sender_source_id)) fail(400, 'invalid_arguments');
    if (p.thread_root_message_id && (p.action !== 'read' || !baseTarget || p.message_id || p.around_message_id)) fail(400, 'invalid_arguments');
    if (p.action === "info") {
      if (!target) fail(404, "target_not_accessible");
      const includeExecutionNodes = p.include_execution_nodes === true && !memory && target.type === "group" &&
        !target.external_source && conversationAccess(this.db, baseTarget!, readerId)?.is_member;
      const viewer = includeExecutionNodes ? ownerAccount(this.db, agent.owner_id) : undefined;
      return {
        target: baseTarget,
        ...(memory ? { metadata_scope: 'current', history_cutoff: p.memory_cutoff } : {}),
        name: target.title,
        type: target.type,
        channel: target.external_source ?? "web",
        visibility: target.visibility, ...senderAccess(target), dissolved_at: target.dissolved_at,
        ...(personal && !memory && this.ctx.personal ? this.ctx.personal.ownerReadLink(personal, baseTarget!) : {}),
        members: members(baseTarget!).map((m) => {
          const node = includeExecutionNodes && m.agent_id ? this.memberExecutionNode(viewer, m.agent_id) : undefined;
          return {
            user_id: m.id,
            name: m.name,
            type: m.kind,
            mention: `<mention type="user" target_id="${m.id}"/>`,
            ...(node ? { execution_node: node } : {}),
          };
        }),
      };
    }
    const identity: Row = {
      version: 3,
      agent: p.agent_id,
      action: p.action,
      target: p.target ?? null,
      query: p.query ?? null,
      keywords: keywords ?? null,
      alternates: alternates ?? null,
      sort: p.action === 'search' ? p.sort ?? 'relevance' : null,
      participant_id: p.participant_id ?? null,
      sender_source_id: p.sender_source_id ?? null,
      message_id: p.message_id ?? null,
      around_message_id: p.around_message_id ?? null,
      thread_root_message_id: effectiveThreadRoot ?? null,
      before: p.before ?? null,
      after: p.after ?? null,
      scope: p.scope ?? "joined",
      ...(memory ? {memory_cutoff:p.memory_cutoff,memory_after:p.memory_after} : {}),
    };
    let cursor: Row | undefined, snapshot: Row | undefined;
    if (p.cursor) {
      try {
        cursor = JSON.parse(Buffer.from(p.cursor, "base64url").toString());
        const r = one(
          this.db,
          "SELECT data FROM agent_work_query_snapshots WHERE snapshot_id=?",
          cursor!.snapshot,
        );
        if (!r) throw Error();
        snapshot = JSON.parse(r.data);
        if (!memory && snapshot!.memory_cutoff !== undefined) throw Error();
        if (
          !Number.isInteger(cursor!.offset) ||
          cursor!.offset < 0 ||
          !Number.isInteger(cursor!.part) ||
          cursor!.part < 0 ||
          Object.keys(identity).some((k) => JSON.stringify(snapshot![k]) !== JSON.stringify(identity[k]))
        )
          throw Error();
      } catch {
        fail(400, "invalid_cursor");
      }
    }
    const next = (ids: string[], offset: number, part = 0) => {
      const id = cursor?.snapshot ?? randomUUID();
      if (!cursor)
        this.db
          .prepare("INSERT INTO agent_work_query_snapshots VALUES(?,?)")
          .run(id, JSON.stringify({ ...identity, ids }));
      return Buffer.from(JSON.stringify({ snapshot: id, offset, part })).toString("base64url");
    };
    if (p.action === "thread_list") {
      if (targetThreadRoot) fail(400, "invalid_arguments");
      if (baseTarget && !target) fail(404, "target_not_accessible");
      const scopedIds = target ? [target.id] : conversations().map((r) => r.id);
      const followed = listAgentFollowedThreads(this.db, readerId, scopedIds);
      const byTarget = new Map(followed.map((item) => [item.target, item]));
      const ids: string[] = snapshot?.ids ?? followed.map((item) => item.target);
      let offset = cursor?.offset ?? 0;
      const page = [];
      const titleCache = new Map<string, string>();
      const titleOf = (cid: string) => {
        const cached = titleCache.get(cid);
        if (cached !== undefined) return cached;
        const found = target?.id === cid ? target.title : conversations().find((r) => r.id === cid)?.title ?? s.conversation(cid, viewerFor(cid), readerId).title;
        titleCache.set(cid, found);
        return found;
      };
      while (offset < ids.length && page.length < limit) {
        const item = byTarget.get(ids[offset++]!);
        if (item) page.push({
          ...item,
          parent_name: titleOf(item.parent_target),
          root_represents: paPrincipal(this.db, item.parent_target, item.root_message_id),
        });
      }
      return {
        threads: page,
        has_more: offset < ids.length,
        next_cursor: offset < ids.length ? next(ids, offset) : null,
      };
    }
    if (p.action === "list") {
      const filtered = conversations().filter(
        (r) =>
          !p.query ||
          r.title.toLowerCase().includes(p.query.toLowerCase()) ||
          members(r.id).some((m) => m.name.toLowerCase().includes(p.query.toLowerCase())),
      );
      const ids: string[] = snapshot?.ids ?? filtered.map((r) => r.id),
        byId = new Map(filtered.map((r) => [r.id, r]));
      let offset = cursor?.offset ?? 0;
      const page = [];
      while (offset < ids.length && page.length < limit) {
        const r = byId.get(ids[offset++]!);
        if (r) {
          page.push({
            target: r.id,
            name: r.title,
            kind: r.type,
            channel: r.external_source ?? "web",
            participants: members(r.id),
            visibility: r.visibility, ...senderAccess(r),
            latest_message_at: r.last_message_at,
            history_availability: "im_history",
          });
        }
      }
      return {
        conversations: page,
        has_more: offset < ids.length,
        next_cursor: offset < ids.length ? next(ids, offset) : null,
      };
    }
    if (!target && (p.action !== "search" || baseTarget)) fail(404, "target_not_accessible");
    if (effectiveThreadRoot && target) threadRootOrFail(this.db, target.id, effectiveThreadRoot);
    if (p.before_message_id && cursor) fail(400, "invalid_arguments");
    const targets = p.action === 'search' ? (target ? [target.id] : conversations().map(r=>r.id)) : [baseTarget!];
    const queryTrimmed = typeof p.query === 'string' && p.query.trim() ? p.query.trim() : undefined;
    const terms = keywords ?? (queryTrimmed ? [queryTrimmed, ...(alternates ?? []).filter(a => a.toLowerCase() !== queryTrimmed.toLowerCase())] : []);
    const matches = searchMessages(this.db, { targets, terms, action:p.action, sort:p.sort, around:p.around_message_id,
      messageId:p.message_id, before:p.before, after:p.after, participantId:p.participant_id, senderSourceId:p.sender_source_id,
      threadRoot: effectiveThreadRoot,
      ...(memory ? {memoryRange:{after:new Date(p.memory_after).toISOString(),cutoff:new Date(p.memory_cutoff).toISOString()}} : {}) });
    const matchesById = new Map(matches.map(row => [row.id, row]));
    let currentIds: string[] = matches.map(row=>row.id);
    if (p.around_message_id) {
      const index = currentIds.indexOf(p.around_message_id);
      if (index < 0) fail(404, 'target_not_accessible');
      if (!snapshot) currentIds = currentIds.slice(Math.max(0,index-5),index+6).reverse();
    }
    if (p.before_message_id) {
      const index = currentIds.indexOf(p.before_message_id);
      if (index < 0) fail(404, 'target_not_accessible');
      currentIds = currentIds.slice(index+1);
    }
    const ids: string[] = snapshot?.ids ?? currentIds,
      available = new Set(currentIds);
    const conversationById = new Map<string, Row>();
    const loadConversations = (cids: Iterable<string>) => {
      const missing: string[] = [];
      for (const cid of cids) {
        if (!conversationById.has(cid)) missing.push(cid);
      }
      if (!missing.length) return;
      for (const row of all(
        this.db,
        'SELECT * FROM conversations WHERE id IN (SELECT value FROM json_each(?))',
        JSON.stringify([...new Set(missing)]),
      )) {
        conversationById.set(String(row.id), row);
      }
    };
    let listedTitlesById: Map<string, string> | undefined;
    const conversationTitleById = new Map<string, string>();
    if (target) conversationTitleById.set(String(target.id), String(target.title));
    const titleForConversation = (cid: string): string => {
      if (target) return target.title;
      const cached = conversationTitleById.get(cid);
      if (cached !== undefined) return cached;
      if (!listedTitlesById) {
        listedTitlesById = new Map(conversations().map((chat: Row) => [String(chat.id), String(chat.title)]));
      }
      const listed = listedTitlesById.get(cid);
      const resolved = listed ?? s.conversation(cid, viewerFor(cid), readerId).title;
      conversationTitleById.set(cid, resolved);
      return resolved;
    };
    const ownerCanReadByConv = new Map<string, boolean>();
    const ownerCanRead = (cid: string): boolean => {
      const cached = ownerCanReadByConv.get(cid);
      if (cached !== undefined) return cached;
      const allowed = !!conversationAccess(this.db, cid, personal!.owner_user_id);
      ownerCanReadByConv.set(cid, allowed);
      return allowed;
    };
    const resolvePersonalFacts = personal ? this.ctx.personal!.createQuerySourceFactsResolver(personal) : undefined;
    const personalPolicyRevision = personal && !memory ? this.ctx.personal!.policy(personal.binding_id).revision : undefined;
    const paSourceReads = personal && !memory ? new Map<string, string>() : undefined;
    const projectItem = (
      m: ReturnType<typeof agentMessageSources>,
      content: Row | undefined,
      partIndex: number,
      partCount: number,
      snippetTruncated = false,
      precomputedPersonalFacts?: { is_owner: boolean; conversation_type: string; delivery: 'participant' | 'observer' },
    ) => {
      let messageConversation = conversationById.get(m.conversation_id);
      if (!messageConversation) {
        messageConversation = one(this.db, "SELECT * FROM conversations WHERE id=?", m.conversation_id)!;
        conversationById.set(m.conversation_id, messageConversation);
      }
      const personalFacts = precomputedPersonalFacts ?? (resolvePersonalFacts ? resolvePersonalFacts(m, messageConversation) : undefined);
      const externalHuman = !!messageConversation.external_source && m.sender_type === 'user' && !!m.sender_source_id;
      const messageTarget = m.thread_root_message_id ? `${m.conversation_id}:${m.thread_root_message_id}` : m.conversation_id;
      const sourceUrlQuery = m.thread_root_message_id
        ? `thread=${encodeURIComponent(m.thread_root_message_id)}&message_id=${encodeURIComponent(m.id)}`
        : `message_id=${encodeURIComponent(m.id)}`;
      return {
        message_id: m.id,
        ...(m.sender_type==='system'?{sender_type:m.sender_type,system_notice:(m.system_notice as Row)?.kind==='agent_processing_failed'
          ? projectFailureNoticeForPeerAgent(m.system_notice as Row) : m.system_notice}:{}),
        ...(memory ? { created_at: m.created_at, content_hash: createHash('sha256').update(m.content).digest('hex'),
          delivery: personalFacts?.delivery ?? 'participant', version_scope: 'verified_at_cutoff' } : {}),
        ...(m.pa_agent_id?{pa_agent_id:m.pa_agent_id}:{}),
        sender: {
          ...(!externalHuman ? { id: m.sender_user_id } : {}),
          name: externalHuman ? matchesById.get(m.id)?.sender_display_name || m.sender_source_id : m.sender.display_name,
          ...(personalFacts ? {is_owner:personalFacts.is_owner} : {}),
          kind: externalHuman ? "external" : m.sender_type,
          ...("represents" in m.sender ? {represents: m.sender.represents} : {}),
          ...(externalHuman
            ? {
                channel: messageConversation.external_source,
                source_id: m.sender_source_id,
              }
            : {}),
        },
        source_time: formatLocalTime(m.created_at, m.timezone ?? undefined),
        source: {
          channel: messageConversation.external_source ?? "web",
          conversation_id: m.conversation_id,
          target: messageTarget,
          name: titleForConversation(m.conversation_id),
          ...(personalFacts?{conversation_type:personalFacts.conversation_type,delivery:personalFacts.delivery}:{}),
          ...(personal ? {owner_can_read: ownerCanRead(m.conversation_id)} : {}),
          url: `${this.ctx.publicUrl.replace(/\/$/, '')}/chat/${encodeURIComponent(m.conversation_id)}?${sourceUrlQuery}`,
        },
        ...(m.interactive ? {interactive:Object.fromEntries(Object.entries(m.interactive).filter(([key])=>key!=='format'&&key!=='catalog_version'))} : {}),
        ...(m.task_cards?.length ? { task_cards: m.task_cards } : {}),
        ...(m.reply_to ? {reply_to:projectChatReplyContext(m.reply_to)} : {}),
        ...(m.attachment_annotation ? {attachment_annotation:projectAttachmentAnnotationForAgent(m.attachment_annotation)} : {}),
        ...(m.attachment_annotations?.length ? {attachment_annotations:m.attachment_annotations.map(item => projectAttachmentAnnotationForAgent(item))} : {}),
        ...(!m.thread_root_message_id && m.thread && m.thread.reply_count > 0
          ? { thread: { target: `${m.conversation_id}:${m.id}`, reply_count: m.thread.reply_count, latest_at: m.thread.latest_at } }
          : {}),
        ...(memory && m.thread_root_message_id ? {thread_root_message_id:m.thread_root_message_id} : {}),
        ...(m.interaction_reply ? {interaction_reply:m.interaction_reply} : {}),
        part_key: String(partIndex),
        total_parts: partCount,
        content: content ? [content] : [],
        complete_message: !snippetTruncated && partCount === 1,
        ...(snippetTruncated ? { snippet_truncated: true } : {}),
      };
    };
    const hydratedById = new Map<string, ReturnType<typeof agentMessageSources>>();
    const ensureHydrated = (startOffset: number, count: number) => {
      const batchIds: string[] = [];
      for (let i = startOffset; i < ids.length && batchIds.length < count; i++) {
        const candidateId = ids[i]!;
        if (available.has(candidateId) && !hydratedById.has(candidateId)) {
          batchIds.push(candidateId);
        }
      }
      if (!batchIds.length) return;
      const enriched = agentMessageSourcesBatch(this.db, s.records.messagesByIds(batchIds));
      for (const msg of enriched) hydratedById.set(msg.id, msg);
      loadConversations(enriched.map(msg => msg.conversation_id));
    };
    let offset = cursor?.offset ?? 0,
      part = cursor?.part ?? 0,
      budget = 24000,
      images = 0;
    const page = [];
    while (offset < ids.length && page.length < limit) {
      const id = ids[offset]!;
      if (!available.has(id)) {
        offset++;
        part = 0;
        continue;
      }
      if (!hydratedById.has(id)) {
        ensureHydrated(offset, limit - page.length);
      }
      const m = hydratedById.get(id)!;
      if (!m.content && !m.sticker && !m.attachments.length && !m.interactive && !m.task_cards?.length && !m.attachment_annotations?.length) {
        offset++;
        part = 0;
        continue;
      }
      const parts: Row[] = [];
      let snippetTruncated = false;
      if (taskNotice(m)) {
        // A Task is one immutable event. Its display text must not generate extra history fragments.
        if (JSON.stringify(m.system_notice).length > 24000) m.system_notice = {...taskNotice(m),task_refs:undefined};
      } else if (m.sticker && !m.content) {
        parts.push(projectStickerForAgent(m.sticker));
      } else if (p.action === 'search' && m.content.length > SEARCH_SNIPPET_LIMIT) {
        const snippet = extractSnippetWindow(m.content, terms, SEARCH_SNIPPET_LIMIT);
        parts.push({ type: "text", text: snippet.text });
        snippetTruncated = snippet.truncated;
      } else {
        for (let i = 0; i < m.content.length; i += 24000)
          parts.push({ type: "text", text: m.content.slice(i, i + 24000) });
      }
      parts.push(
        ...m.attachments.map((a: Row) => ({
          type: isRasterImageMime(a.content_type) ? "image" : "attachment",
          ...a,
        })),
      );
      let messageConversation = conversationById.get(m.conversation_id);
      if (!messageConversation) {
        messageConversation = one(this.db, "SELECT * FROM conversations WHERE id=?", m.conversation_id)!;
        conversationById.set(m.conversation_id, messageConversation);
      }
      const personalFacts = resolvePersonalFacts ? resolvePersonalFacts(m, messageConversation) : undefined;
      // Structured-only messages still need a result row for their payload.
      const partCount = Math.max(1, parts.length);
      while (part < partCount && page.length < limit) {
        const content = parts[part],
          cost = taskNotice(m) ? Math.min(24000, JSON.stringify(m.system_notice).length) : content?.text?.length ?? 0;
        if (cost > budget || (content?.type === "image" && images >= 4)) break;
        budget -= cost;
        if (content?.type === "image") images++;
        if (paSourceReads) paSourceReads.set(m.id, m.conversation_id);
        page.push(projectItem(m, content, part, partCount, snippetTruncated, personalFacts));
        part++;
      }
      if (part < partCount) break;
      offset++;
      part = 0;
    }
    if (paSourceReads && paSourceReads.size > 0) {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO pa_source_reads(binding_id,message_id,conversation_id,policy_revision)
           SELECT ?, json_extract(value,'$.message_id'), json_extract(value,'$.conversation_id'), ?
           FROM json_each(?)`,
        )
        .run(
          personal!.binding_id,
          personalPolicyRevision!,
          JSON.stringify([...paSourceReads.entries()].map(([message_id, conversation_id]) => ({ message_id, conversation_id }))),
        );
    }
    let threadRootProjection: Row | undefined;
    if (p.action === "read" && effectiveThreadRoot && !p.cursor && !p.before_message_id && !p.around_message_id && !p.message_id) {
      const rootMsg = agentMessageSources(this.db, s.message(effectiveThreadRoot));
      const rootParts: Row[] = [];
      if (rootMsg.sticker && !rootMsg.content) rootParts.push(projectStickerForAgent(rootMsg.sticker));
      else if (rootMsg.content) rootParts.push({ type: "text", text: rootMsg.content.slice(0, 24000) });
      rootParts.push(...rootMsg.attachments.map((a: Row) => ({ type: isRasterImageMime(a.content_type) ? "image" : "attachment", ...a })));
      const { part_key: _pk, total_parts: _tp, complete_message: _cm, ...rootProjected } = projectItem(rootMsg, rootParts[0], 0, 1);
      threadRootProjection = { ...rootProjected, content: rootParts };
    }
    return {
      target: effectiveThreadRoot && baseTarget ? `${baseTarget}:${effectiveThreadRoot}` : baseTarget,
      name: target?.title,
      kind: target?.type,
      channel: target?.external_source ?? "web",
      ...(threadRootProjection ? { thread_root: threadRootProjection } : {}),
      messages: page,
      history_scope: "im_history",
      ...(memory ? { history_cutoff: p.memory_cutoff, history_after: p.memory_after,
        availability: 'Only versions with durable matching snapshots at the cutoff are included; later or unproven versions are unavailable.' } : {}),
      has_more: offset < ids.length,
      next_cursor: offset < ids.length ? next(ids, offset, part) : null,
    };
  }
}
/** Apply the same Work ownership, visibility and deletion checks to both user entry points. */
export function workProfile(ctx:ImContext,user:Row,id:string,owner:boolean) {
  const {db}=ctx;
  const p = one(
    db,
    "SELECT * FROM agent_profiles WHERE agent_id=? AND is_stale=0 AND work_mode='global'",
    id,
  );
  if (!p || (owner && p.owner_id !== user.owner_id) || !canViewAgentWork(db, user, p)) fail(404, "agent_not_accessible");
  if (one(db,"SELECT 1 FROM agent_deletions WHERE agent_id=? AND (state!='failed' OR purged=1)",id)) fail(409,'agent_deletion_requested');
  return p;
}

// The UI and an approved PA request share the same durable stop identity and receipt.
export async function stopAgentWork(ctx:ImContext,actor:Row,agentId:string,operation_id:string,target:NonNullable<ReturnType<Work['stopTarget']>>){
    const agent=workProfile(ctx,actor,agentId,true);
    const db=ctx.db,w=ctx.gateway.work;
    const previous=one(db,'SELECT * FROM agent_work_stops WHERE operation_id=?',operation_id);
    const {agent_id,node_id,owner_id}=agent;
    if(previous) {
      if(previous.actor_user_id!==actor.id||previous.agent_id!==agent_id||previous.node_id!==node_id||
          previous.owner_id!==owner_id||previous.target_json!==JSON.stringify(target))fail(409,'operation_id_reused');
      if(previous.result_json)return workHttp.stop.response.parse(JSON.parse(previous.result_json));
    }
    const state=lifecycle(db,agent_id);
    const connection=ctx.gateway.nodes.get(node_id);
    const current=state.desired==='enabled'&&connection&&connection.owner_id===owner_id&&ctx.gateway.valid(connection)&&connection.node_epoch===target.node_epoch;
    if(previous&&(!current||state.revision!==previous.lifecycle_revision))return {status:'pending'};
    if(!previous) {
      const active=current?w.stopTarget(agent_id):undefined;
      let rejected;
      if(!active||!isDeepStrictEqual(active,target)) {
        const ended=one(db,`SELECT 1 FROM agent_work_turns t JOIN agent_work_sessions s USING(session_id)
          WHERE s.root_agent_id=? AND s.scope='global_main' AND t.session_id=? AND t.turn_id=?
          AND json_extract(t.payload,'$.status') IN ('completed','interrupted','failed','cancelled','ended')`,agent_id,target.session_id,target.turn_id);
        rejected={status:ended?'ended':'stale'};
      }
      db.prepare(`INSERT INTO agent_work_stops(operation_id,agent_id,actor_user_id,owner_id,node_id,lifecycle_revision,target_json,confirmed_at,result_json)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(operation_id,agent_id,actor.id,owner_id,node_id,state.revision,JSON.stringify(target),now(),rejected?JSON.stringify(rejected):null);
      if(rejected)return rejected;
    }
    // A lost response can only be queried by operation ID. Never re-dispatch a cancellation.
    const reply=await ctx.gateway.request(node_id,'agent.work.stop',{
      agent_id,owner_id,operation_id,target,lifecycle_revision:state.revision,check_only:!!previous,
    }).catch(()=>({status:'pending' as const}));
    const result=workHttp.stop.response.parse(reply);
    if(result.status!=='pending')db.prepare('UPDATE agent_work_stops SET result_json=? WHERE operation_id=? AND result_json IS NULL')
      .run(JSON.stringify(result),operation_id);
    return result;
}

/** Cancel ordinary active work and pause tasks under the same owner and receipt as the Work UI. */
export async function cancelAgentWork(ctx:ImContext,actor:Row,agentId:string,operation_id:string,session_id?:string,turn_id?:string){
    const db=ctx.db,agent=workProfile(ctx,actor,agentId,true);
    const {agent_id,node_id,owner_id}=agent;
    const state=lifecycle(db,agent_id);
    const connection=ctx.gateway.nodes.get(node_id);
    const online=state.desired==='enabled'&&connection&&connection.owner_id===owner_id&&ctx.gateway.valid(connection);
    const previous=one(db,'SELECT * FROM agent_work_stops WHERE operation_id=?',operation_id);
    let targetEpoch=connection?.node_epoch??0;
    let targetRevision=state.revision;
    if(previous) {
      const prevTarget=JSON.parse(previous.target_json);
      if(previous.actor_user_id!==actor.id||previous.agent_id!==agent_id||previous.node_id!==node_id||
          previous.owner_id!==owner_id||prevTarget.kind!=='active_turn'||
          prevTarget.session_id!==(session_id??null)||prevTarget.turn_id!==(turn_id??null))fail(409,'operation_id_reused');
      if(previous.result_json)return workHttp.cancel.response.parse(JSON.parse(previous.result_json));
      if(!online||state.revision!==previous.lifecycle_revision||connection.node_epoch!==prevTarget.node_epoch)
        return {status:'pending' as const};
      targetEpoch=prevTarget.node_epoch;
      targetRevision=previous.lifecycle_revision;
    } else {
      if(!online)return {status:'stale' as const};
      const target={kind:'active_turn' as const,node_epoch:connection.node_epoch,session_id:session_id??null,turn_id:turn_id??null};
      db.prepare(`INSERT INTO agent_work_stops(operation_id,agent_id,actor_user_id,owner_id,node_id,lifecycle_revision,target_json,confirmed_at,result_json)
        VALUES(?,?,?,?,?,?,?,?,NULL)`).run(operation_id,agent_id,actor.id,owner_id,node_id,state.revision,JSON.stringify(target),now());
    }
    // A lost response can only be queried by operation ID. Never re-dispatch a cancellation.
    const reply=await ctx.gateway.request(node_id,'agent.work.cancel',{
      agent_id,owner_id,operation_id,lifecycle_revision:targetRevision,node_epoch:targetEpoch,check_only:!!previous,
      ...(session_id?{session_id}:{}),...(turn_id?{turn_id}:{}),
    }).catch(()=>({status:'pending' as const}));
    const result=workHttp.cancel.response.parse(reply);
    if(result.status!=='pending')db.prepare('UPDATE agent_work_stops SET result_json=? WHERE operation_id=? AND result_json IS NULL')
      .run(JSON.stringify(result),operation_id);
    return result;
}

export function registerWorkRoutes(app: FastifyInstance, ctx: ImContext) {
  const db = ctx.db,
    w = ctx.gateway.work;
  // Gently slim legacy bloated work tables in small batches; cancel immediately on server close.
  let slimTimer: ReturnType<typeof setInterval> | null = setInterval(() => {
    try {
      const processed = w.slimLegacyBatch(10);
      if (processed === 0 && slimTimer) {
        clearInterval(slimTimer);
        slimTimer = null;
      }
    } catch {
      // Best-effort background maintenance; never fail requests.
    }
  }, 60_000);
  slimTimer.unref();
  // Ongoing 10-minute sweep keeps redaction tombstones, terminal PA evidence, and deferred
  // ring-buffer WAL/freelist reclamation bounded without blocking live work-sync HTTP requests.
  let periodicMaintenanceTimer: ReturnType<typeof setInterval> | null = setInterval(() => {
    try {
      const cleaned = pruneWorkSyncRedactions(db) + compactExpiredPaOperations(db);
      if (cleaned > 0 || w.consumeReclaimPending()) reclaimSqliteSpace(db, { force: true });
    } catch {
      // Best-effort background maintenance; never fail requests.
    }
  }, 10 * 60_000);
  periodicMaintenanceTimer.unref();
  app.addHook('onClose', async () => {
    if (slimTimer) {
      clearInterval(slimTimer);
      slimTimer = null;
    }
    if (periodicMaintenanceTimer) {
      clearInterval(periodicMaintenanceTimer);
      periodicMaintenanceTimer = null;
    }
  });
  function profile(req: any, owner = false) {
    return workProfile(ctx,ctx.identity.authenticateRequest(req),params(req).agent_id,owner);
  }
  function integer(value: unknown, fallback: number): number {
    if (value === undefined) return fallback;
    const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(n)) fail(400, 'invalid_arguments');
    return n;
  }
  const boundedLimit = (value: unknown, fallback: number, maximum: number) =>
    Math.min(maximum, Math.max(1, integer(value, fallback)));
  function readable(req: Parameters<typeof params>[0], session?: string) {
    const id = params(req).agent_id;
    rejectDeletedExecution(ctx, ctx.identity.authenticateRequest(req), id, session ? 'session' : 'agent', session ?? id);
    return profile(req).agent_id;
  }
  app.route({ ...workHttp.view.route, handler: async (req) => {
    const q = query(req, workHttp.view.route), agentId = params(req).agent_id;
    const viewer = ctx.identity.authenticateRequest(req);
    rejectDeletedExecution(ctx, viewer, agentId, q.message_id ? 'message' : 'agent', q.message_id ?? agentId);
    const p = profile(req);
    const combined = q.timeline === 'combined';
    if (q.timeline !== undefined && (!combined || q.catalog !== 'separate' || q.before_turn !== undefined)) fail(400, 'invalid_arguments');
    const before = combined ? integer(q.before_seq, Number.MAX_SAFE_INTEGER) : undefined;
    return workHttp.view.response.parse(await w.viewOnline(p.agent_id, q.before_turn, boundedLimit(q.limit, 20, 50), q.view === 'summary', q.message_id, q.catalog === 'separate', before, viewer.owner_id === p.owner_id));
  } });
  app.route({ ...workHttp.activity.route, handler: (req) => {
    const q = query(req, workHttp.activity.route), agentId = params(req).agent_id;
    const viewer = ctx.identity.authenticateRequest(req);
    rejectDeletedExecution(ctx, viewer, agentId, 'agent', agentId);
    const p = profile(req), root = p.agent_id;
    if (q.after_session !== undefined && typeof q.after_session !== 'string') fail(400, 'invalid_arguments');
    return workHttp.activity.response.parse({
      ...w.activity(root, p.node_id, q.after_session ?? '', boundedLimit(q.limit, 12, 24), viewer.owner_id === p.owner_id),
      execution_mode: p.execution_mode,
    });
  } });
  app.route({ ...workHttp.delegation.route, handler: (req) => {
    const q = query(req, workHttp.delegation.route), root = readable(req);
    const window = q.window ?? '3d';
    const now = Date.now();
    if ((window !== '3d' && window !== '2h') ||
      (q.after_session !== undefined && typeof q.after_session !== 'string')) fail(400, 'invalid_arguments');
    const time = q.until === undefined ? now : typeof q.until === 'string' ? Date.parse(q.until) : NaN;
    if (!Number.isFinite(time) || time > now || time < 0) fail(400, 'invalid_arguments');
    const node = one(db, 'SELECT node_id FROM agent_profiles WHERE agent_id=?', root)!.node_id;
    return workHttp.delegation.response.parse(w.delegation(root, node, window, new Date(time).toISOString(), q.after_session ?? '', boundedLimit(q.limit, 24, 24)));
  } });
  app.route({ ...workHttp.focus.route, handler: async (req) => {
    const messageId = query(req, workHttp.focus.route).message_id, agentId = params(req).agent_id;
    const user = ctx.identity.authenticateRequest(req);
    if (typeof messageId !== "string" || !messageId) fail(400, "invalid_arguments");
    rejectDeletedExecution(ctx, user, agentId, 'message', messageId);
    return workHttp.focus.response.parse({focus: await w.focusOnline(profile(req).agent_id, messageId, query(req, workHttp.focus.route).catalog === 'separate')});
  } });
  app.route({ ...workHttp.catalog.route, handler: (req) => {
    const q = query(req, workHttp.catalog.route), root = readable(req);
    for (const field of ['after_session', 'parent_session_id', 'tool_call_id', 'child_agent_id'] as const)
      if (q[field] !== undefined && (typeof q[field] !== 'string' || !q[field])) fail(400, 'invalid_arguments');
    if (q.historical !== undefined && (q.historical !== '1' || q.parent_session_id || q.tool_call_id || q.child_agent_id)) fail(400, 'invalid_arguments');
    if ((q.tool_call_id && !q.parent_session_id) || (q.parent_session_id && !q.tool_call_id && !q.child_agent_id)) fail(400, 'invalid_arguments');
    return workHttp.catalog.response.parse(w.catalog(root, q.after_session ?? '', boundedLimit(q.limit, 20, 50),
      {parent: q.parent_session_id, call: q.tool_call_id, agent: q.child_agent_id, historical: q.historical === "1"}));
  } });
  app.route({ ...workHttp.session.route, handler: (req) => {
    const id = params(req).session_id;
    return workHttp.session.response.parse(w.session(readable(req, id), id));
  } });
  app.route({ ...workHttp.turns.route, handler: async (req) => {
    const id = params(req).session_id, q = query(req, workHttp.turns.route);
    const root=readable(req,id);
    const owner=ctx.identity.authenticateRequest(req).owner_id===profile(req).owner_id;
    return workHttp.turns.response.parse(await w.turnsOnline(root, id, q.before_turn, boundedLimit(q.limit, 20, 50), q.view === 'summary', q.catalog === 'separate',owner));
  } });
  app.route({ ...workHttp.turn.route, handler: async req => {
    const {session_id, turn_id} = params(req);
    return workHttp.turn.response.parse(await w.executionFocusOnline(readable(req, session_id), session_id, turn_id));
  } });
  app.route({ ...workHttp.controls.route, handler: async (req) => {
    const id = params(req).session_id, q = query(req, workHttp.controls.route);
    return workHttp.controls.response.parse(await w.controlsOnline(readable(req, id), id, integer(q.after_seq, 0), boundedLimit(q.limit, 20, 100)));
  } });
  app.route({ ...workHttp.items.route, handler: async (req) => {
    const p = params(req), q = query(req, workHttp.items.route);
    const preview = q.view === 'preview';
    const watermarked = preview || q.catalog === 'separate';
    return workHttp.items.response.parse(await w.itemsOnline(readable(req, p.session_id), p.session_id, p.turn_id, integer(q.after_seq, 0),
      boundedLimit(q.limit, watermarked ? 20 : 100, preview ? 20 : 200),
      q.after_revision === undefined ? undefined : integer(q.after_revision, 0), watermarked, preview));
  } });
  app.route({ ...workHttp.item.route, handler: async (req) => {
    const p = params(req);
    return workHttp.item.response.parse(await w.itemOnline(readable(req, p.session_id), p.session_id, p.turn_id, p.item_id));
  } });
  app.route({ ...workHttp.stop.route, handler: async req => {
    const agent=profile(req,true), actor=ctx.identity.authenticateRequest(req);
    const input=workHttp.stop.bodySchema.safeParse(body(req));
    if(!input.success)fail(400,'invalid_arguments');
    const {operation_id,target}=input.data;
    return stopAgentWork(ctx,actor,agent.agent_id,operation_id,target);
  } });
  app.route({ ...workHttp.cancel.route, handler: async req => {
    const agent=profile(req,true), actor=ctx.identity.authenticateRequest(req);
    const input=workHttp.cancel.bodySchema.safeParse(body(req));
    if(!input.success)fail(400,'invalid_arguments');
    const {operation_id,session_id,turn_id}=input.data;
    return cancelAgentWork(ctx,actor,agent.agent_id,operation_id,session_id,turn_id);
  } });
  app.route({ ...workHttp.permission.route, handler: async (req) => {
    const a = profile(req, true),
      id = params(req).request_id,
      b = body(req);
    if (one(db, 'SELECT 1 FROM worker_permission_cards WHERE agent_id=? AND request_id=?', a.agent_id, id))
      fail(409, 'worker_owner_chat_required');
    const item = all(
      db,
      "SELECT i.*,s.node_id FROM agent_work_items i JOIN agent_work_sessions s USING(session_id) WHERE s.root_agent_id=? AND i.item_id=?",
      a.agent_id,
      `permission:${id}`,
    ).find((r) => {
      const p = JSON.parse(r.payload),
        t = one(
          db,
          "SELECT payload FROM agent_work_turns WHERE session_id=? AND turn_id=?",
          r.session_id,
          r.turn_id,
        );
      return (
        p.status === "pending" &&
        p.node_epoch ===
          (one(db, "SELECT node_epoch FROM node_binding_state WHERE node_id=?", r.node_id)
            ?.node_epoch ?? 0) &&
        t &&
        ["running", "waiting_permission", "unknown"].includes(JSON.parse(t.payload).status)
      );
    });
    if (!item) fail(409, "request_ended");
    requireLifecycle(db,a.agent_id,JSON.parse(item.payload).lifecycle_revision);
    if (!JSON.parse(item.payload).options?.some((o: Row) => o.id === b.decision))
      fail(409, "invalid_decision");
    const result = await ctx.gateway.request(a.node_id, "agent.work.permission", {
      request_id: id,
      root_agent_id: a.agent_id,
      lifecycle_revision:JSON.parse(item.payload).lifecycle_revision,
      session_id: item.session_id,
      decision: b.decision,
      reason: b.reason ?? "",
    });
    if (!result.ok) fail(409, result.error ?? "request_ended");
    return workHttp.permission.response.parse({ ok: true, request_id: id });
  } });
}
