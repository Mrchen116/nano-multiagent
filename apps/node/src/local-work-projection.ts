import type {
  MainAgentRuntime,
  WorkJournalEvent,
  WorkProgress,
  WorkerRuntime,
} from '@nano/product-contracts';
import { decodeWorkEvent } from '@nano/product-contracts';
import type {
  WorkExecutionLink,
  WorkItem,
  WorkSession,
  WorkTurn,
  WorkTurnPage,
  WorkView,
} from '@nano/product-contracts/im-work-http';

const PREVIEW_BYTES = 4 * 1024;
const PREVIEW_IDENTITY_FIELDS = [
  'id',
  'call_id',
  'tool_call_id',
  'message_id',
  'source_session_id',
  'source_worker_id',
  'target_worker_id',
  'child_session_id',
  'created_agent_id',
] as const;
const PREVIEW_FIELDS = [
  ...PREVIEW_IDENTITY_FIELDS,
  'name',
  'tool_name',
  'label',
  'emoji',
  'role',
  'status',
  'duration_ms',
  'reason',
  'source_kind',
  'reasoning_content',
  'text',
  'output',
] as const;

const WORKER_DETAIL_EVENTS = new Set(['turn_started', 'message', 'tool_start', 'tool_end', 'turn_end']);
const CONTROL_KINDS = new Set([
  'control_result',
  'recording_degraded',
  'model_fallback',
  'cron_trigger',
  'cron_delivery',
]);
const SKIPPED_ITEM_KINDS = new Set([
  'turn_started',
  'turn_start',
  'model_selected',
  'turn_end',
  'tool_result_committed',
  'turn_input_committed',
  'run_heartbeat',
  'inbox_wake_admitted',
]);

function workTerminalStatus(kind: string, payload: Record<string, unknown>): string {
  if (kind === 'run_failed') return 'failed';
  if (kind === 'run_cancelled') return 'cancelled';
  if (typeof payload.status === 'string' && payload.status) return payload.status;
  if (typeof payload.stop_reason === 'string') {
    if (payload.stop_reason === 'completed') return 'completed';
    if (['cancelled', 'aborted', 'interrupted'].includes(payload.stop_reason)) return 'interrupted';
    return 'failed';
  }
  return payload.completed === false ? 'failed' : 'completed';
}

function previewPayload(payload: Record<string, unknown>, budget = PREVIEW_BYTES): Record<string, unknown> {
  const preview: Record<string, unknown> = payload.worker_relation ? { worker_relation: true } : {};
  for (const key of PREVIEW_FIELDS) {
    const value = payload[key];
    if (typeof value === 'string') {
      const identity = (PREVIEW_IDENTITY_FIELDS as readonly string[]).includes(key);
      preview[key] = identity ? value : value.slice(0, key === 'text' || key === 'output' || key === 'reasoning_content' ? 320 : 120);
    } else if (key === 'duration_ms' && typeof value === 'number') {
      preview.duration_ms = value;
    } else {
      continue;
    }
    if (Buffer.byteLength(JSON.stringify(preview)) > budget) delete preview[key];
  }
  return preview;
}

interface InternalTurn {
  session_id: string;
  turn_id: string;
  seq: number;
  status: string;
  usage: WorkTurn['usage'];
  scope?: string;
  job_id?: string | null;
  run_id?: string | null;
  description?: string | null;
  origin?: WorkTurn['origin'];
  trigger?: WorkTurn['trigger'];
  model_id?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  elapsed_ms?: number | null;
  error?: unknown;
  tool_count?: number;
  model_request_state?: string | null;
  items: Map<string, WorkItem>;
}

interface InternalSession {
  session_id: string;
  scope: string;
  runtime?: WorkerRuntime;
  runtime_display_name?: string | null;
  has_work_records?: boolean;
  retired?: boolean;
  title?: string | null;
  status?: string | null;
  description?: string | null;
  parent_session_id?: string | null;
  parent_tool_call_id?: string | null;
  child_agent_id?: string | null;
  trigger?: string | null;
  job_id?: string | null;
  last_seq: number;
}

export interface LocalWorkProjectionOptions {
  rootAgentId: string;
  mainRuntime?: MainAgentRuntime;
  mainRuntimeDisplayName?: string | null;
  fallbackMainSessionId?: string | null;
  progress?: WorkProgress | null;
  lifecycleDisabled?: boolean;
  lifecycleStopping?: boolean;
  health?: WorkView['health'];
  online?: boolean;
}

export interface ProjectedLocalWork {
  buildView(limit?: number): WorkView;
  buildTurnsPage(sessionId: string, options?: { beforeTurn?: string; limit?: number }): WorkTurnPage;
  getItem(sessionId: string, turnId: string, itemId: string): WorkItem | null;
  mainSessionId(): string | null;
}

/** Project durable local WorkJournalEvents into standard WorkView/WorkTurnPage/WorkItem structures. */
export function projectLocalWork(
  events: readonly WorkJournalEvent[],
  options: LocalWorkProjectionOptions,
): ProjectedLocalWork {
  const sessions = new Map<string, InternalSession>();
  const turnsBySession = new Map<string, Map<string, InternalTurn>>();
  const controlsBySession = new Map<string, WorkItem[]>();
  const childByParentCall = new Map<string, WorkSession[]>();
  let latestSeq = 0;

  const ensureSession = (sessionId: string, scope = 'global_main'): InternalSession => {
    let existing = sessions.get(sessionId);
    if (!existing) {
      existing = { session_id: sessionId, scope, last_seq: 0 };
      sessions.set(sessionId, existing);
    }
    return existing;
  };

  const ensureTurn = (sessionId: string, turnId: string, seq: number): InternalTurn => {
    let byTurn = turnsBySession.get(sessionId);
    if (!byTurn) {
      byTurn = new Map();
      turnsBySession.set(sessionId, byTurn);
    }
    let turn = byTurn.get(turnId);
    if (!turn) {
      const session = sessions.get(sessionId);
      turn = {
        session_id: sessionId,
        turn_id: turnId,
        seq,
        status: 'unknown',
        usage: null,
        scope: session?.scope,
        items: new Map(),
      };
      byTurn.set(turnId, turn);
    }
    return turn;
  };

  const dedupedBySeq = new Map<number, WorkJournalEvent>();
  for (const raw of events) {
    if (raw.root_agent_id !== options.rootAgentId) continue;
    dedupedBySeq.set(raw.seq, raw);
  }
  const orderedEvents = [...dedupedBySeq.values()].sort((a, b) => a.seq - b.seq);

  for (const raw of orderedEvents) {
    let decoded;
    try {
      decoded = decodeWorkEvent(raw);
    } catch {
      continue;
    }
    const { event: e, fact } = decoded;
    const rev = e.seq;
    if (rev > latestSeq) latestSeq = rev;
    const p = e.payload;
    const kind = e.type;
    const sessionId = e.session_id;
    const observedAt = e.observed_at ?? null;

    if (fact?.type === 'session_registered') {
      const meta = fact.payload;
      if (meta.scope === 'global_main' && !meta.retired) {
        for (const s of sessions.values()) {
          if (s.scope === 'global_main' && s.session_id !== sessionId && !s.retired) {
            s.retired = true;
          }
        }
      }
      const s = ensureSession(sessionId, meta.scope);
      s.scope = meta.scope;
      if (meta.runtime !== undefined) s.runtime = meta.runtime;
      if (meta.runtime_display_name !== undefined) s.runtime_display_name = meta.runtime_display_name;
      if (meta.parent_session_id !== undefined) s.parent_session_id = meta.parent_session_id;
      if (meta.child_agent_id !== undefined) s.child_agent_id = meta.child_agent_id;
      if (meta.title !== undefined) s.title = meta.title;
      if (meta.description !== undefined) s.description = meta.description;
      if (meta.retired !== undefined) s.retired = meta.retired;
      s.last_seq = rev;
      continue;
    }

    if (fact?.type === 'session_linked') {
      const meta = fact.payload;
      const child = ensureSession(meta.child_session_id, 'subagent');
      child.parent_session_id = meta.parent_session_id;
      if (meta.parent_tool_call_id) child.parent_tool_call_id = meta.parent_tool_call_id;
      if (meta.title) child.title = meta.title;
      if (meta.description) child.description = meta.description;
      child.last_seq = rev;
      continue;
    }

    if (fact?.type === 'worker_state') {
      const meta = fact.payload;
      const s = ensureSession(sessionId, 'worker');
      s.scope = 'worker';
      s.parent_session_id = meta.parent_session_id;
      s.parent_tool_call_id = meta.call_id;
      s.title = meta.title;
      s.runtime = meta.runtime;
      if (meta.runtime_display_name !== undefined) s.runtime_display_name = meta.runtime_display_name;
      s.status = meta.status;
      s.last_seq = rev;
      if (meta.turn_usage) {
        const turn = ensureTurn(sessionId, meta.turn_usage.turn_id, rev);
        if (!turn.finished_at) {
          turn.status = 'ended';
          turn.finished_at = observedAt;
        }
        if (meta.turn_usage.total_tokens !== null && (turn.status === 'ended' || turn.usage?.total_tokens === undefined)) {
          turn.usage = { ...turn.usage, total_tokens: meta.turn_usage.total_tokens };
        }
      } else if (meta.runtime !== 'dsh' && ['completed', 'failed', 'interrupted'].includes(meta.status)) {
        const byTurn = turnsBySession.get(sessionId);
        const latestActive = byTurn
          ? [...byTurn.values()].filter(t => ['running', 'waiting_permission', 'unknown'].includes(t.status)).at(-1)
          : undefined;
        if (latestActive) {
          latestActive.status = meta.status;
          latestActive.finished_at = observedAt;
        }
      }
      continue;
    }

    const existingSession = sessions.get(sessionId);
    if (existingSession) {
      existingSession.last_seq = rev;
      if (existingSession.scope === 'worker' && WORKER_DETAIL_EVENTS.has(kind)) {
        existingSession.has_work_records = true;
      }
    }

    let turnId = e.turn_id ?? undefined;
    if (!turnId && typeof p.run_id === 'string' && !['cron_trigger', 'cron_delivery'].includes(kind)) {
      const byTurn = turnsBySession.get(sessionId);
      if (byTurn) {
        const matched = [...byTurn.values()].findLast(t => t.run_id === p.run_id);
        turnId = matched?.turn_id;
      }
    }

    if (!turnId) {
      if (CONTROL_KINDS.has(kind)) {
        const list = controlsBySession.get(sessionId) ?? [];
        list.push({
          item_id: e.event_id,
          seq: rev,
          kind,
          payload: { ...p },
          revision: rev,
          observed_at: observedAt,
        });
        controlsBySession.set(sessionId, list);
      }
      continue;
    }

    const turn = ensureTurn(sessionId, turnId, rev);
    if (fact?.type === 'inbox_wake_admitted') {
      turn.trigger = { kind: 'inbox', submission_id: fact.payload.submission_id };
    }
    if (fact?.type === 'turn_started' || fact?.type === 'turn_start') {
      const tp = fact.payload;
      turn.status = 'running';
      if (tp.origin !== undefined) turn.origin = tp.origin;
      if (tp.trigger !== undefined) turn.trigger = tp.trigger;
      if (tp.trigger?.job_id !== undefined) turn.job_id = tp.trigger.job_id;
      turn.model_id = tp.model_id ?? tp.model ?? turn.model_id;
      if (tp.run_id !== undefined) turn.run_id = tp.run_id;
      turn.started_at = tp.started_at ?? observedAt ?? turn.started_at;
    }
    const ended =
      fact?.type === 'turn_end' ||
      fact?.type === 'run_completed' ||
      fact?.type === 'run_failed' ||
      fact?.type === 'run_cancelled';
    if (ended) {
      const ep = fact.payload;
      turn.status = workTerminalStatus(kind, ep as Record<string, unknown>);
      turn.finished_at = ep.finished_at ?? observedAt;
      turn.elapsed_ms = ep.elapsed_ms ?? ep.duration_ms ?? turn.elapsed_ms;
      if (ep.error !== undefined) turn.error = ep.error;
      turn.model_id = ep.model ?? turn.model_id;
      if (ep.usage) {
        turn.usage = {
          ...ep.usage,
          context_used: ep.usage.context_used ?? ep.usage.prompt_tokens,
          output: ep.usage.output ?? ep.usage.completion_tokens,
          context_window: ep.context_window ?? ep.usage.context_window,
        };
      }
    }
    if (fact?.type === 'model_selected') turn.model_id = fact.payload.model;
    if (kind === 'permission_request') turn.status = 'waiting_permission';
    if (fact?.type === 'permission_resolved' && turn.status === 'waiting_permission') {
      const reqId = `permission:${fact.payload.request_id}`;
      const stillPending = [...turn.items.values()].some(
        item => item.kind === 'permission' && item.item_id !== reqId && item.payload.status === 'pending',
      );
      turn.status = stillPending ? 'waiting_permission' : 'running';
    }
    if (SKIPPED_ITEM_KINDS.has(kind)) continue;

    let itemKind = kind;
    let itemId = e.event_id;
    let callId: string | undefined;
    switch (fact?.type) {
      case 'tool_start':
      case 'tool_end':
      case 'draft_withheld':
      case 'message_sent':
      case 'dispatch_confirmed':
      case 'inbox_read_committed':
        callId = fact.payload.call_id ?? fact.payload.tool_call_id;
        if (callId) {
          itemKind = 'tool';
          itemId = `tool:${callId}`;
        }
        break;
      case 'permission_request':
      case 'permission_resolved':
        itemKind = 'permission';
        itemId = `permission:${fact.payload.request_id}`;
        break;
      case 'message':
      case 'message_delta':
      case 'text_delta':
        if (fact.payload.message_id) itemId = `message:${fact.payload.message_id}`;
        break;
    }

    const old = turn.items.get(itemId);
    const payload: Record<string, unknown> = old ? { ...old.payload } : {};
    if (itemKind === 'tool') {
      if (fact?.type === 'tool_start' || fact?.type === 'tool_end') {
        const tp = fact.payload;
        Object.assign(payload, tp, {
          input: tp.arguments ?? payload.input ?? {},
          reason: tp.reason_code,
          id: callId,
          status: kind === 'tool_start' ? 'running' : tp.error || tp.is_error ? 'failed' : 'completed',
          output: tp.presentation?.summary ?? payload.output,
          name: tp.name ?? tp.tool_name ?? payload.name ?? 'tool',
        });
        for (const key of ['label', 'summary', 'detail', 'emoji'] as const) {
          if (tp.presentation?.[key] !== undefined) payload[key] = tp.presentation[key];
        }
      } else {
        const existingFacts = Array.isArray(payload.work_facts) ? [...payload.work_facts] : [];
        existingFacts.push({ type: kind, ...p });
        payload.work_facts = existingFacts;
      }
    } else if (fact?.type === 'permission_request' || fact?.type === 'permission_resolved') {
      const pp = fact.payload;
      Object.assign(payload, pp.permission_request ?? pp, {
        lifecycle_revision: pp.lifecycle_revision ?? pp.permission_request?.lifecycle_revision,
        status: kind === 'permission_resolved' ? 'resolved' : 'pending',
      });
    } else if (fact?.type === 'message_delta' || fact?.type === 'text_delta') {
      payload.text = String(payload.text ?? '') + String(fact.payload.text ?? fact.payload.delta ?? '');
    } else {
      Object.assign(payload, p);
    }

    const seq = old?.seq ?? rev;
    payload.seq = seq;
    turn.items.set(itemId, {
      item_id: itemId,
      seq,
      kind: itemKind,
      payload,
      revision: rev,
      observed_at: observedAt,
    });
  }

  const toWorkSession = (s: InternalSession): WorkSession => ({
    session_id: s.session_id,
    scope: s.scope,
    ...(s.runtime ? { runtime: s.runtime } : {}),
    ...(s.runtime_display_name !== undefined ? { runtime_display_name: s.runtime_display_name } : {}),
    ...(s.has_work_records ? { has_work_records: true } : {}),
    ...(s.retired ? { retired: true } : {}),
    title: s.title ?? null,
    status: s.status ?? null,
    description: s.description ?? null,
    parent_session_id: s.parent_session_id ?? null,
    parent_tool_call_id: s.parent_tool_call_id ?? null,
    child_agent_id: s.child_agent_id ?? null,
    trigger: s.trigger ?? null,
    job_id: s.job_id ?? null,
  });

  for (const s of sessions.values()) {
    if (s.parent_session_id && s.parent_tool_call_id && (s.scope !== 'worker' || s.has_work_records)) {
      const key = `${s.parent_session_id}::${s.parent_tool_call_id}`;
      const list = childByParentCall.get(key) ?? [];
      list.push(toWorkSession(s));
      childByParentCall.set(key, list);
    }
  }

  const decorateItem = (sessionId: string, item: WorkItem, applyPreview: boolean): WorkItem => {
    let executionLinks: WorkExecutionLink[] | undefined;
    if (item.kind === 'tool') {
      const callId = typeof item.payload.id === 'string' ? item.payload.id : undefined;
      const links: WorkExecutionLink[] = [];
      if (callId) {
        const children = childByParentCall.get(`${sessionId}::${callId}`) ?? [];
        for (const child of children) {
          links.push({ kind: 'child', session_id: child.session_id, title: child.title ?? undefined });
        }
      }
      const related = item.payload.related_session_ids;
      if (Array.isArray(related)) {
        for (const relId of related) {
          if (typeof relId !== 'string' || links.some(l => l.session_id === relId)) continue;
          const target = sessions.get(relId);
          if (target && (target.scope !== 'worker' || target.has_work_records)) {
            links.push({ kind: 'related', session_id: relId, title: target.title ?? undefined });
          }
        }
      }
      if (links.length > 0) executionLinks = links;
    }

    const serializedSize = applyPreview ? Buffer.byteLength(JSON.stringify(item.payload)) : 0;
    if (applyPreview && serializedSize > PREVIEW_BYTES) {
      return {
        ...item,
        payload: previewPayload(item.payload),
        detail_deferred: true,
        ...(executionLinks ? { execution_links: executionLinks } : {}),
      };
    }
    return {
      ...item,
      ...(executionLinks ? { execution_links: executionLinks } : {}),
    };
  };

  const toWorkTurn = (t: InternalTurn): WorkTurn => ({
    session_id: t.session_id,
    turn_id: t.turn_id,
    seq: t.seq,
    status: t.status,
    usage: t.usage,
    scope: t.scope ?? sessions.get(t.session_id)?.scope,
    job_id: t.job_id ?? null,
    run_id: t.run_id ?? null,
    description: t.description ?? null,
    origin: t.origin ?? null,
    trigger: t.trigger ?? null,
    model_id: t.model_id ?? null,
    started_at: t.started_at ?? null,
    finished_at: t.finished_at ?? null,
    elapsed_ms: t.elapsed_ms ?? null,
    ...(t.error !== undefined ? { error: t.error } : {}),
    items: [...t.items.values()]
      .sort((a, b) => a.seq - b.seq)
      .map(item => decorateItem(t.session_id, item, true)),
    next_items_cursor: null,
  });

  const findMainSession = (): InternalSession | undefined => {
    const mains = [...sessions.values()].filter(s => s.scope === 'global_main');
    const active = mains.find(s => !s.retired);
    const resolved = active ?? mains.sort((a, b) => b.last_seq - a.last_seq)[0];
    if (resolved) return resolved;
    const fallbackId = options.fallbackMainSessionId?.trim();
    if (!fallbackId) return undefined;
    const existing = sessions.get(fallbackId);
    if (existing) return existing;
    return {
      session_id: fallbackId,
      scope: 'global_main',
      runtime: options.mainRuntime ?? 'dsh',
      runtime_display_name: options.mainRuntimeDisplayName ?? null,
      retired: false,
      has_work_records: turnsBySession.has(fallbackId),
      last_seq: latestSeq,
    };
  };

  const buildTurnsPage = (
    sessionId: string,
    pageOptions: { beforeTurn?: string; limit?: number } = {},
  ): WorkTurnPage => {
    const limit = Math.max(1, Math.min(pageOptions.limit ?? 20, 100));
    const allTurns = [...(turnsBySession.get(sessionId)?.values() ?? [])].sort((a, b) => b.seq - a.seq);
    let filtered = allTurns;
    if (pageOptions.beforeTurn) {
      const idx = allTurns.findIndex(t => t.turn_id === pageOptions.beforeTurn);
      filtered = idx >= 0 ? allTurns.slice(idx + 1) : [];
    }
    const page = filtered.slice(0, limit);
    const hasMore = filtered.length > limit;
    const lastTurn = page.at(-1);
    return {
      turns: page.map(toWorkTurn),
      next_cursor: hasMore && lastTurn ? lastTurn.turn_id : null,
      next_turn_id: hasMore ? filtered[limit]?.turn_id ?? null : null,
      next_turn_seq: hasMore ? filtered[limit]?.seq ?? null : null,
      control_items: controlsBySession.get(sessionId) ?? [],
    };
  };

  const buildView = (limit = 20): WorkView => {
    const main = findMainSession();
    const mainId = main?.session_id ?? null;
    const effectiveRuntime = (main?.runtime ?? options.mainRuntime ?? 'dsh') as WorkerRuntime;
    const mainPage = mainId
      ? buildTurnsPage(mainId, { limit })
      : { turns: [], next_cursor: null, next_turn_id: null, next_turn_seq: null, control_items: [] };
    const latestTurn = mainPage.turns[0];
    const mainExecution =
      latestTurn && ['running', 'waiting_permission'].includes(latestTurn.status)
        ? latestTurn.status
        : 'idle';
    const latestUsageTurn = mainPage.turns.find(t => t.usage !== null);
    const otherExecutions = [...sessions.values()]
      .filter(s => s.session_id !== mainId && (s.scope !== 'worker' || s.has_work_records))
      .sort((a, b) => b.last_seq - a.last_seq)
      .map(toWorkSession);

    return {
      root_agent_id: options.rootAgentId,
      main_session_id: mainId,
      main_runtime: effectiveRuntime,
      main_runtime_display_name: main?.runtime_display_name ?? options.mainRuntimeDisplayName ?? null,
      native_trajectory_supported: effectiveRuntime === 'dsh',
      revision: latestSeq,
      node_connection_state: options.online === false ? 'offline' : 'online',
      record_sync_state: 'current',
      main_execution: mainExecution,
      latest_main_usage: latestUsageTurn?.usage
        ? { ...latestUsageTurn.usage, turn_id: latestUsageTurn.turn_id, model_id: latestUsageTurn.model_id ?? null }
        : null,
      other_executions: otherExecutions,
      turns: mainPage.turns,
      next_cursor: mainPage.next_cursor,
      next_turn_id: mainPage.next_turn_id,
      next_turn_seq: mainPage.next_turn_seq,
      control_items: mainPage.control_items,
      ...(options.progress ? { progress: options.progress } : {}),
      ...(options.lifecycleDisabled ? { lifecycle_disabled: true } : {}),
      ...(options.lifecycleStopping ? { lifecycle_stopping: true } : {}),
      ...(options.health !== undefined ? { health: options.health } : {}),
    };
  };

  const getItem = (sessionId: string, turnId: string, itemId: string): WorkItem | null => {
    const item = turnsBySession.get(sessionId)?.get(turnId)?.items.get(itemId);
    return item ? decorateItem(sessionId, item, false) : null;
  };

  return {
    buildView,
    buildTurnsPage,
    getItem,
    mainSessionId: () => findMainSession()?.session_id ?? null,
  };
}


const LOCAL_WORK_RESPONSE_BUDGET_BYTES = 960 * 1024;
const LOCAL_WORK_MAX_ITEM_PAGES = 50;

export interface LocalTurnItemPageReader {
  query(input: {
    agent_id: string;
    owner_id: string;
    action: 'items';
    session_id: string;
    turn_id: string;
    after_seq: number;
    limit: number;
    view_mode: 'preview';
  }): { ok: boolean; data?: unknown };
}

/** Stitch remaining local turn items beyond NodeWorkStore's 40-item inline cap for Desktop `local_direct`.
 *
 * Args:
 *   workStore: Local `NodeWorkStore` reader sharing the same local `seq` coordinate space (`delta = 0`).
 *   agentId: Authorized root Agent identifier.
 *   ownerId: Local node owner identifier.
 *   turns: Initial `view` or `turns` slice from `NodeWorkStore`.
 *
 * Returns:
 *   Turns with trailing items (including the final assistant reply) stitched within the 960 KiB response budget.
 */
export function stitchLocalLongTurnItems<T extends WorkView['turns'][number]>(
  workStore: LocalTurnItemPageReader,
  agentId: string,
  ownerId: string,
  turns: T[],
): T[] {
  if (!turns.some(turn => turn.next_items_cursor)) return turns;
  let totalBytes = Buffer.byteLength(JSON.stringify(turns), 'utf8');
  return turns.map(turn => {
    if (!turn.next_items_cursor || totalBytes >= LOCAL_WORK_RESPONSE_BUDGET_BYTES) return turn;
    const mergedItems = [...turn.items];
    const seenIds = new Set(mergedItems.map(item => item.item_id));
    let cursor: string | null = turn.next_items_cursor;
    for (let page = 0; page < LOCAL_WORK_MAX_ITEM_PAGES && cursor; page += 1) {
      const afterSeq = Number(cursor);
      if (!Number.isFinite(afterSeq)) break;
      const more = workStore.query({
        agent_id: agentId,
        owner_id: ownerId,
        action: 'items',
        session_id: turn.session_id,
        turn_id: turn.turn_id,
        after_seq: afterSeq,
        limit: 200,
        view_mode: 'preview',
      });
      if (!more.ok) break;
      const payload = more.data as { items?: WorkItem[]; next_cursor?: string | null };
      const pageItems = Array.isArray(payload.items) ? payload.items : [];
      if (pageItems.length === 0) {
        cursor = null;
        break;
      }
      let budgetHit = false;
      let lastAcceptedSeq: number | null = null;
      for (const item of pageItems) {
        if (seenIds.has(item.item_id)) {
          lastAcceptedSeq = item.seq;
          continue;
        }
        const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8');
        if (totalBytes + itemBytes > LOCAL_WORK_RESPONSE_BUDGET_BYTES) {
          budgetHit = true;
          break;
        }
        seenIds.add(item.item_id);
        mergedItems.push(item);
        totalBytes += itemBytes;
        lastAcceptedSeq = item.seq;
      }
      if (budgetHit) {
        cursor = lastAcceptedSeq !== null ? String(lastAcceptedSeq) : cursor;
        break;
      }
      cursor = payload.next_cursor ?? null;
    }
    return {
      ...turn,
      items: mergedItems,
      next_items_cursor: cursor,
    };
  });
}
