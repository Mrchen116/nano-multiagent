import type { DatabaseSync } from 'node:sqlite';
import { all, one } from './context.js';
import type { WorkExecutionLink, WorkItemData, WorkItemRecord } from './work-record-types.js';

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

const operationNames = ['delegate_worker', 'read_worker', 'send_message', 'subagent', 'subagent_fork', 'workflow', 'interrupt_agent', 'wait_agent', 'agent_creation'];

function operationEvidence(db: DatabaseSync, row: ToolItemIdentity, payload: WorkItemData, deferred: boolean) {
  if (deferred && operationNames.includes(String(payload.name))) {
    // Stored previews from previous versions may omit the addressed worker or receipt.
    // Select only the native facts needed here, never the full deferred message/script.
    const stored = one(db, `SELECT json_object(
      'input',json_object('action',json_extract(payload,'$.input.action'), 'control',json_extract(payload,'$.input.control'),
        'worker_id',json_extract(payload,'$.input.worker_id'), 'agent',coalesce(json_extract(payload,'$.input.agent'),json_extract(payload,'$.input.agent_id')),
        'target',json_extract(payload,'$.input.target')),
      'related_session_ids',json_extract(payload,'$.related_session_ids'),
      'detail',json_object('child_session_id',json_extract(payload,'$.detail.child_session_id'),
        'delegation_kind',json_extract(payload,'$.detail.delegation_kind'),
        'native_view',CASE WHEN json_type(payload,'$.detail.native_view')='object' THEN json_object() END,
        'status',json_extract(payload,'$.detail.status'),'agent',json_object('agent_id',json_extract(payload,'$.detail.agent.agent_id')),
        'urls',json_object('settings',json_extract(payload,'$.detail.urls.settings')))) AS facts
      FROM agent_work_items WHERE session_id=? AND turn_id=? AND item_id=?`, row.session_id, row.turn_id, row.item_id)!;
    return JSON.parse(stored.facts) as WorkItemData;
  }
  return payload;
}

type ToolItemIdentity = Pick<WorkItemRecord, 'session_id' | 'turn_id' | 'item_id'>;

type Candidate = {session: string; kind: WorkExecutionLink['kind']; turn?: string; workerOnly?: boolean; registeredTarget?: boolean};

interface PreloadedSession {
  session_id: string;
  scope: string;
  parent_session_id: string | null;
  title: string | null;
  workerRevision: unknown;
  hasTurns: unknown;
  evictedTurns: unknown;
  latestTurnId: unknown;
}

interface PreloadedTurn {
  turn_id: string;
  status: string | null;
  started: unknown;
}

/** Per-page batch cache shared across `workExecutionLinks` and `WorkRecords` worker lookups. */
export interface WorkExecutionLinkCache {
  readonly sessionId: string;
  readonly factsByCall: Map<string, Array<{ session: string; turn?: string }>>;
  readonly registeredByCall: Map<string, PreloadedSession[]>;
  readonly deferredEvidenceByItem: Map<string, WorkItemData>;
  readonly sessionsById: Map<string, PreloadedSession | null>;
  readonly specificTurns: Map<string, PreloadedTurn | null>;
  readonly earliestTurns: Map<string, PreloadedTurn | null>;
  readonly workerTurnsWithItems: Set<string>;
  hasExactChild(call: string): boolean;
  childWorkerById(targetSessionId: string): { session_id: string; detailed: unknown } | undefined;
  childWorkerByCall(call: string): { session_id: string; detailed: unknown } | undefined;
}

export interface PreloadWorkItemInput {
  row: ToolItemIdentity;
  kind: string;
  payload: WorkItemData;
  deferred: boolean;
  call?: string;
  workerTarget?: string;
  sourceWorker?: string;
}

function collectPayloadCandidates(
  payload: WorkItemData,
  evidence: WorkItemData,
  candidates: Candidate[],
): void {
  const input = record(evidence.input), detail = record(evidence.detail);
  const { action } = input;
  const agent = input.agent ?? input.agent_id, chat = input.target;
  const nativeChild = detail.child_session_id;
  if (payload.status === 'completed') {
    const related = evidence.related_session_ids;
    if (Array.isArray(related)) {
      for (const id of related) if (typeof id === 'string') candidates.push({ session: id, kind: 'related', registeredTarget: true });
    }
    // Native tool views predate dedicated relationship facts. Other tools may return arbitrary JSON.
    if ((payload.name === 'subagent' || payload.name === 'subagent_fork' || payload.name === 'send_message') &&
        typeof nativeChild === 'string' && detail.native_view && ['continuable', 'foreground', 'background'].includes(String(detail.delegation_kind)) &&
        !candidates.some(link => link.session === nativeChild)) {
      candidates.push({ session: nativeChild, kind: payload.name === 'send_message' ? 'related' : 'child' });
    }
    const workerTarget = payload.name === 'delegate_worker' && (action === 'send' || action === 'stop') ||
      payload.name === 'read_worker' && (action === 'read' || action === 'summary') ? input.worker_id
      : payload.name === 'send_message' && !chat ? agent : undefined;
    if (typeof workerTarget === 'string') candidates.push({ session: workerTarget, kind: 'related', workerOnly: true });
  }
}

/** Batch-load all execution link events, child sessions, and turns for a page of items in one parent session. */
export function preloadWorkExecutionLinks(
  db: DatabaseSync,
  root: string,
  sessionId: string,
  scope: string,
  items: readonly PreloadWorkItemInput[],
): WorkExecutionLinkCache {
  const factsByCall = new Map<string, Array<{ session: string; turn?: string }>>();
  const registeredByCall = new Map<string, PreloadedSession[]>();
  const deferredEvidenceByItem = new Map<string, WorkItemData>();
  const sessionsById = new Map<string, PreloadedSession | null>();
  const specificTurns = new Map<string, PreloadedTurn | null>();
  const earliestTurns = new Map<string, PreloadedTurn | null>();
  const workerTurnsWithItems = new Set<string>();

  const linkCallIds = new Set<string>();
  const sessionCallIds = new Set<string>();
  const deferredRequests: Array<{ turn_id: string; item_id: string }> = [];
  const extraSessionIds = new Set<string>();

  for (const item of items) {
    if (item.workerTarget) extraSessionIds.add(item.workerTarget);
    if (item.sourceWorker) extraSessionIds.add(item.sourceWorker);
    if (item.kind !== 'tool') continue;
    if (typeof item.call === 'string' && item.call) sessionCallIds.add(item.call);
    if (scope !== 'worker' && item.row.item_id.startsWith('tool:')) {
      const toolCall = item.row.item_id.slice('tool:'.length);
      linkCallIds.add(toolCall);
      sessionCallIds.add(toolCall);
      if (item.deferred && operationNames.includes(String(item.payload.name))) {
        deferredRequests.push({ turn_id: item.row.turn_id, item_id: item.row.item_id });
      }
    }
  }

  if (linkCallIds.size > 0) {
    const factRows = all(
      db,
      `SELECT json_extract(payload,'$.parent_tool_call_id') AS parent_call,
        json_extract(payload,'$.child_session_id') AS session,
        json_extract(payload,'$.child_turn_id') AS turn
       FROM agent_work_events
       WHERE root_agent_id=? AND session_id=? AND type='session_linked'
         AND json_extract(payload,'$.parent_tool_call_id') IN (SELECT value FROM json_each(?))
       ORDER BY revision`,
      root,
      sessionId,
      JSON.stringify([...linkCallIds]),
    );
    for (const row of factRows) {
      const key = String(row.parent_call);
      let list = factsByCall.get(key);
      if (!list) factsByCall.set(key, list = []);
      list.push({ session: String(row.session), turn: row.turn ?? undefined });
      extraSessionIds.add(String(row.session));
    }
  }

  if (sessionCallIds.size > 0) {
    const regRows = all(
      db,
      `SELECT session_id, scope, parent_session_id,
        json_extract(payload,'$.parent_tool_call_id') AS parent_call,
        json_extract(payload,'$.title') AS title,
        json_extract(payload,'$.worker_records_revision') AS workerRevision,
        json_extract(payload,'$.has_turns') AS hasTurns,
        json_extract(payload,'$.evicted_turns') AS evictedTurns,
        json_extract(payload,'$.latest_turn_id') AS latestTurnId
       FROM agent_work_sessions
       WHERE root_agent_id=? AND parent_session_id=?
         AND json_extract(payload,'$.parent_tool_call_id') IN (SELECT value FROM json_each(?))`,
      root,
      sessionId,
      JSON.stringify([...sessionCallIds]),
    ) as Array<PreloadedSession & { parent_call: string }>;
    for (const row of regRows) {
      const key = String(row.parent_call);
      let list = registeredByCall.get(key);
      if (!list) registeredByCall.set(key, list = []);
      list.push(row);
      sessionsById.set(row.session_id, row);
    }
  }

  if (deferredRequests.length > 0) {
    const defRows = all(
      db,
      `SELECT i.turn_id, i.item_id, json_object(
        'input',json_object('action',json_extract(i.payload,'$.input.action'), 'control',json_extract(i.payload,'$.input.control'),
          'worker_id',json_extract(i.payload,'$.input.worker_id'), 'agent',coalesce(json_extract(i.payload,'$.input.agent'),json_extract(i.payload,'$.input.agent_id')),
          'target',json_extract(i.payload,'$.input.target')),
        'related_session_ids',json_extract(i.payload,'$.related_session_ids'),
        'detail',json_object('child_session_id',json_extract(i.payload,'$.detail.child_session_id'),
          'delegation_kind',json_extract(i.payload,'$.detail.delegation_kind'),
          'native_view',CASE WHEN json_type(i.payload,'$.detail.native_view')='object' THEN json_object() END,
          'status',json_extract(i.payload,'$.detail.status'),'agent',json_object('agent_id',json_extract(i.payload,'$.detail.agent.agent_id')),
          'urls',json_object('settings',json_extract(i.payload,'$.detail.urls.settings')))) AS facts
       FROM json_each(?) req
       JOIN agent_work_items i ON i.session_id=?
         AND i.turn_id=json_extract(req.value,'$.turn_id')
         AND i.item_id=json_extract(req.value,'$.item_id')`,
      JSON.stringify(deferredRequests),
      sessionId,
    );
    for (const row of defRows) {
      deferredEvidenceByItem.set(`${row.turn_id}\0${row.item_id}`, JSON.parse(String(row.facts)) as WorkItemData);
    }
  }

  // Collect all candidate links across the page so we can batch-fetch remaining target sessions and turns.
  const allCandidates: Candidate[] = [];
  if (scope !== 'worker') {
    for (const item of items) {
      if (item.kind !== 'tool' || !item.row.item_id.startsWith('tool:')) continue;
      const toolCall = item.row.item_id.slice('tool:'.length);
      const itemCandidates: Candidate[] = [];
      for (const fact of factsByCall.get(toolCall) ?? []) {
        itemCandidates.push({ session: fact.session, kind: 'child', turn: fact.turn });
      }
      for (const reg of registeredByCall.get(toolCall) ?? []) {
        if (['subagent', 'workflow', 'worker'].includes(reg.scope) && !itemCandidates.some(c => c.session === reg.session_id)) {
          itemCandidates.push({ session: reg.session_id, kind: 'child' });
        }
      }
      const evidence = item.deferred && operationNames.includes(String(item.payload.name))
        ? deferredEvidenceByItem.get(`${item.row.turn_id}\0${item.row.item_id}`) ?? item.payload
        : item.payload;
      collectPayloadCandidates(item.payload, evidence, itemCandidates);
      for (const c of itemCandidates) {
        extraSessionIds.add(c.session);
        allCandidates.push(c);
      }
    }
  }

  const missingSessionIds = [...extraSessionIds].filter(id => !sessionsById.has(id));
  if (missingSessionIds.length > 0) {
    const extraRows = all(
      db,
      `SELECT session_id, scope, parent_session_id,
        json_extract(payload,'$.title') AS title,
        json_extract(payload,'$.worker_records_revision') AS workerRevision,
        json_extract(payload,'$.has_turns') AS hasTurns,
        json_extract(payload,'$.evicted_turns') AS evictedTurns,
        json_extract(payload,'$.latest_turn_id') AS latestTurnId
       FROM agent_work_sessions
       WHERE root_agent_id=? AND session_id IN (SELECT value FROM json_each(?))`,
      root,
      JSON.stringify(missingSessionIds),
    ) as PreloadedSession[];
    for (const row of extraRows) sessionsById.set(row.session_id, row);
    for (const id of missingSessionIds) {
      if (!sessionsById.has(id)) sessionsById.set(id, null);
    }
  }

  const specificTurnPairs = new Map<string, { session_id: string; turn_id: string }>();
  const earliestTurnSessionIds = new Set<string>();
  for (const c of allCandidates) {
    const target = sessionsById.get(c.session);
    if (!target || c.session === sessionId) continue;
    if (c.workerOnly && target.scope !== 'worker') continue;
    if (c.registeredTarget) {
      if (!['global_main', 'subagent', 'workflow', 'worker'].includes(target.scope)) continue;
    } else if (target.parent_session_id !== sessionId || !['subagent', 'workflow', 'worker'].includes(target.scope)) continue;
    if (target.scope === 'worker' && !target.workerRevision) continue;
    if (c.turn) {
      specificTurnPairs.set(`${c.session}\0${c.turn}`, { session_id: c.session, turn_id: c.turn });
    } else {
      earliestTurnSessionIds.add(c.session);
    }
  }

  if (specificTurnPairs.size > 0) {
    const rows = all(
      db,
      `SELECT t.session_id, t.turn_id,
        json_extract(t.payload,'$.status') AS status,
        json_extract(t.payload,'$.started_at') AS started
       FROM json_each(?) req
       JOIN agent_work_turns t ON t.session_id=json_extract(req.value,'$.session_id')
         AND t.turn_id=json_extract(req.value,'$.turn_id')`,
      JSON.stringify([...specificTurnPairs.values()]),
    ) as Array<PreloadedTurn & { session_id: string }>;
    for (const row of rows) specificTurns.set(`${row.session_id}\0${row.turn_id}`, row);
    for (const key of specificTurnPairs.keys()) {
      if (!specificTurns.has(key)) specificTurns.set(key, null);
    }
  }

  if (earliestTurnSessionIds.size > 0) {
    const rows = all(
      db,
      `SELECT session_id, turn_id, status, started FROM (
         SELECT t.session_id, t.turn_id,
           json_extract(t.payload,'$.status') AS status,
           json_extract(t.payload,'$.started_at') AS started,
           ROW_NUMBER() OVER (PARTITION BY t.session_id ORDER BY t.seq ASC) AS rn
         FROM agent_work_turns t
         WHERE t.session_id IN (SELECT value FROM json_each(?))
       ) WHERE rn = 1`,
      JSON.stringify([...earliestTurnSessionIds]),
    ) as Array<PreloadedTurn & { session_id: string }>;
    for (const row of rows) earliestTurns.set(row.session_id, row);
    for (const sid of earliestTurnSessionIds) {
      if (!earliestTurns.has(sid)) earliestTurns.set(sid, null);
    }
  }

  // Batch-check worker turns that ended without a started_at timestamp for any stored items.
  const workerItemChecks = new Map<string, { session_id: string; turn_id: string }>();
  for (const c of allCandidates) {
    const target = sessionsById.get(c.session);
    if (!target || target.scope !== 'worker' || !target.workerRevision) continue;
    const trace = c.turn ? specificTurns.get(`${c.session}\0${c.turn}`) : earliestTurns.get(c.session);
    if (!trace) continue;
    const focus = c.turn ?? (c.kind === 'child' ? trace.turn_id : undefined);
    if (focus && trace.status === 'ended' && !trace.started) {
      workerItemChecks.set(`${c.session}\0${focus}`, { session_id: c.session, turn_id: focus });
    }
  }
  if (workerItemChecks.size > 0) {
    const rows = all(
      db,
      `SELECT json_extract(req.value,'$.session_id') AS session_id,
        json_extract(req.value,'$.turn_id') AS turn_id
       FROM json_each(?) req
       WHERE EXISTS (
         SELECT 1 FROM agent_work_items i
         WHERE i.session_id=json_extract(req.value,'$.session_id')
           AND i.turn_id=json_extract(req.value,'$.turn_id')
       )`,
      JSON.stringify([...workerItemChecks.values()]),
    );
    for (const row of rows) workerTurnsWithItems.add(`${row.session_id}\0${row.turn_id}`);
  }

  return {
    sessionId,
    factsByCall,
    registeredByCall,
    deferredEvidenceByItem,
    sessionsById,
    specificTurns,
    earliestTurns,
    workerTurnsWithItems,
    hasExactChild(call: string): boolean {
      const list = registeredByCall.get(call);
      if (!list) return false;
      return list.some(s => s.scope !== 'worker' || (s.workerRevision !== null && s.workerRevision !== undefined));
    },
    childWorkerById(targetSessionId: string): { session_id: string; detailed: unknown } | undefined {
      const s = sessionsById.get(targetSessionId);
      if (!s || s.parent_session_id !== sessionId || s.scope !== 'worker') return undefined;
      return { session_id: s.session_id, detailed: s.workerRevision };
    },
    childWorkerByCall(call: string): { session_id: string; detailed: unknown } | undefined {
      const found = registeredByCall.get(call)?.find(s => s.scope === 'worker');
      return found ? { session_id: found.session_id, detailed: found.workerRevision } : undefined;
    },
  };
}

/** Resolve launch facts and exact operation targets against readable work in this Agent's tree. */
export function workExecutionLinks(
  db: DatabaseSync,
  root: string,
  row: ToolItemIdentity,
  payload: WorkItemData,
  deferred: boolean,
  preloaded?: WorkExecutionLinkCache,
) {
  const links: WorkExecutionLink[] = [];
  const call = row.item_id.slice('tool:'.length);
  const candidates: Candidate[] = [];
  const facts = preloaded
    ? (preloaded.factsByCall.get(call) ?? [])
    : all(db, `SELECT json_extract(payload,'$.child_session_id') AS session,
        json_extract(payload,'$.child_turn_id') AS turn FROM agent_work_events
        WHERE root_agent_id=? AND session_id=? AND type='session_linked'
          AND json_extract(payload,'$.parent_tool_call_id')=? ORDER BY revision`, root, row.session_id, call);
  for (const fact of facts) candidates.push({session:fact.session, kind:'child', turn:fact.turn ?? undefined});
  // Worker dispatches and older singular launch records store the call directly on the session.
  const registered = preloaded
    ? (preloaded.registeredByCall.get(call) ?? []).filter(s => ['subagent', 'workflow', 'worker'].includes(s.scope))
    : all(db, `SELECT session_id FROM agent_work_sessions
        WHERE root_agent_id=? AND parent_session_id=? AND json_extract(payload,'$.parent_tool_call_id')=?
          AND scope IN ('subagent','workflow','worker')`, root, row.session_id, call);
  for (const {session_id} of registered) {
    if (!candidates.some(link => link.session === session_id)) candidates.push({session:session_id, kind:'child'});
  }
  const evidence = preloaded
    ? (deferred && operationNames.includes(String(payload.name))
        ? preloaded.deferredEvidenceByItem.get(`${row.turn_id}\0${row.item_id}`) ?? operationEvidence(db, row, payload, deferred)
        : payload)
    : operationEvidence(db, row, payload, deferred);
  const input = record(evidence.input), detail = record(evidence.detail);
  const {action, control} = input;
  const agent = input.agent ?? input.agent_id, chat = input.target;
  const created = detail.status === 'created' && typeof record(detail.urls).settings === 'string' ? record(detail.agent).agent_id : undefined;
  if (payload.name === 'agent_creation' && payload.status === 'completed' && (action === 'create' || action === 'status') && typeof created === 'string')
    payload.created_agent_id = created;
  else delete payload.created_agent_id;
  collectPayloadCandidates(payload, evidence, candidates);
  const workflowMayLaunch = payload.name === 'workflow' &&
    (action == null || action === 'launch' || action === 'control' && (control === 'resume' || control === 'restart_child'));
  const mayLaunch = payload.name === 'subagent' || payload.name === 'subagent_fork' ||
    payload.name === 'delegate_worker' && (action === 'start' || action === 'send') ||
    payload.name === 'send_message' && typeof agent === 'string' && !chat;
  // An operation may have produced its tool record before the child's journal
  // reports a wake. This flag only schedules a reread; it never creates a link.
  let pending = payload.status !== 'failed' && (workflowMayLaunch || mayLaunch && !candidates.some(c => c.kind === 'child'));
  for (const candidate of candidates) {
    if (candidate.kind === 'related' && candidates.some(link => link.kind === 'child' && link.session === candidate.session)) continue;
    const {session, turn, kind} = candidate;
    const target = preloaded && preloaded.sessionsById.has(session)
      ? preloaded.sessionsById.get(session) ?? undefined
      : one(db, `SELECT scope, parent_session_id, json_extract(payload,'$.title') AS title,
          json_extract(payload,'$.worker_records_revision') AS workerRevision,
          json_extract(payload,'$.has_turns') AS hasTurns,
          json_extract(payload,'$.evicted_turns') AS evictedTurns,
          json_extract(payload,'$.latest_turn_id') AS latestTurnId FROM agent_work_sessions
          WHERE root_agent_id=? AND session_id=?`, root, session);
    if (!target) { pending = true; continue; }
    if (session === row.session_id || candidate.workerOnly && target.scope !== 'worker') continue;
    if (candidate.registeredTarget) {
      if (!['global_main','subagent','workflow','worker'].includes(target.scope)) continue;
    } else if (target.parent_session_id !== row.session_id || !['subagent','workflow','worker'].includes(target.scope)) continue;
    if (target.scope === 'worker' && !target.workerRevision) { pending = true; continue; }
    const turnQuery = "SELECT turn_id,json_extract(payload,'$.status') AS status,json_extract(payload,'$.started_at') AS started FROM agent_work_turns WHERE session_id=?";
    const trace = turn
      ? (preloaded && preloaded.specificTurns.has(`${session}\0${turn}`)
          ? preloaded.specificTurns.get(`${session}\0${turn}`) ?? undefined
          : one(db, turnQuery + ' AND turn_id=?', session, turn))
      : (preloaded && preloaded.earliestTurns.has(session)
          ? preloaded.earliestTurns.get(session) ?? undefined
          : one(db, turnQuery + ' ORDER BY seq LIMIT 1', session));
    if (!trace) {
      if (!target.hasTurns || (turn && !target.evictedTurns)) {
        pending = true;
        continue;
      }
      const evictedFocus = turn ?? (kind === 'child' && target.scope === 'worker' && typeof target.latestTurnId === 'string' ? target.latestTurnId : undefined);
      if (!links.some(link => link.session_id === session && link.turn_id === evictedFocus))
        links.push({kind, session_id:session, ...(evictedFocus && {turn_id:evictedFocus}), ...(target.title && {title:target.title})});
      continue;
    }
    const focus = turn ?? (kind === 'child' && target.scope === 'worker' ? trace.turn_id : undefined);
    // A later wake can make this worker readable while the original dispatch still has only a usage receipt.
    if (focus && target.scope === 'worker' && trace.status === 'ended' && !trace.started) {
      const hasItems = preloaded
        ? preloaded.workerTurnsWithItems.has(`${session}\0${focus}`)
        : Boolean(one(db, 'SELECT 1 FROM agent_work_items WHERE session_id=? AND turn_id=? LIMIT 1', session, focus));
      if (!hasItems) {
        pending = true;
        continue;
      }
    }
    if (!links.some(link => link.session_id === session && link.turn_id === focus))
      links.push({kind, session_id:session, ...(focus && {turn_id:focus}), ...(target.title && {title:target.title})});
  }
  return {...(links.length > 0 && {execution_links:links}), ...(pending && {execution_links_pending:true as const})};
}
