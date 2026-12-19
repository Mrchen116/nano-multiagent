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

/** Resolve launch facts and exact operation targets against readable work in this Agent's tree. */
export function workExecutionLinks(db: DatabaseSync, root: string, row: ToolItemIdentity, payload: WorkItemData, deferred: boolean) {
  const links: WorkExecutionLink[] = [];
  const call = row.item_id.slice('tool:'.length);
  const candidates: Candidate[] = [];
  const facts = all(db, `SELECT json_extract(payload,'$.child_session_id') AS session,
    json_extract(payload,'$.child_turn_id') AS turn FROM agent_work_events
    WHERE root_agent_id=? AND session_id=? AND type='session_linked'
      AND json_extract(payload,'$.parent_tool_call_id')=? ORDER BY revision`, root, row.session_id, call);
  for (const fact of facts) candidates.push({session:fact.session, kind:'child', turn:fact.turn ?? undefined});
  // Worker dispatches and older singular launch records store the call directly on the session.
  const registered = all(db, `SELECT session_id FROM agent_work_sessions
    WHERE root_agent_id=? AND parent_session_id=? AND json_extract(payload,'$.parent_tool_call_id')=?
      AND scope IN ('subagent','workflow','worker')`, root, row.session_id, call);
  for (const {session_id} of registered) {
    if (!candidates.some(link => link.session === session_id)) candidates.push({session:session_id, kind:'child'});
  }
  const evidence = operationEvidence(db, row, payload, deferred);
  const input = record(evidence.input), detail = record(evidence.detail);
  const {action, control} = input;
  const agent = input.agent ?? input.agent_id, chat = input.target;
  const created = detail.status === 'created' && typeof record(detail.urls).settings === 'string' ? record(detail.agent).agent_id : undefined;
  const nativeChild = detail.child_session_id;
  if (payload.name === 'agent_creation' && payload.status === 'completed' && (action === 'create' || action === 'status') && typeof created === 'string')
    payload.created_agent_id = created;
  else delete payload.created_agent_id;
  if (payload.status === 'completed') {
    const related = evidence.related_session_ids;
    if (Array.isArray(related)) {
      for (const id of related) if (typeof id === 'string') candidates.push({session:id, kind:'related', registeredTarget:true});
    }
    // Native tool views predate dedicated relationship facts. Other tools may return arbitrary JSON.
    if ((payload.name === 'subagent' || payload.name === 'subagent_fork' || payload.name === 'send_message') &&
        typeof nativeChild === 'string' && detail.native_view && ['continuable','foreground','background'].includes(String(detail.delegation_kind)) &&
        !candidates.some(link => link.session === nativeChild))
      candidates.push({session:nativeChild, kind:payload.name === 'send_message' ? 'related' : 'child'});
    const workerTarget = payload.name === 'delegate_worker' && (action === 'send' || action === 'stop') ||
      payload.name === 'read_worker' && (action === 'read' || action === 'summary') ? input.worker_id
      : payload.name === 'send_message' && !chat ? agent : undefined;
    if (typeof workerTarget === 'string') candidates.push({session:workerTarget, kind:'related', workerOnly:true});
  }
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
    const target = one(db, `SELECT scope, parent_session_id, json_extract(payload,'$.title') AS title,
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
    const trace = turn ? one(db, turnQuery+' AND turn_id=?', session, turn)
      : one(db, turnQuery+' ORDER BY seq LIMIT 1', session);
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
    if (focus && target.scope === 'worker' && trace.status === 'ended' && !trace.started &&
        !one(db, 'SELECT 1 FROM agent_work_items WHERE session_id=? AND turn_id=? LIMIT 1', session, focus)) {
      pending = true;
      continue;
    }
    if (!links.some(link => link.session_id === session && link.turn_id === focus))
      links.push({kind, session_id:session, ...(focus && {turn_id:focus}), ...(target.title && {title:target.title})});
  }
  return {...(links.length > 0 && {execution_links:links}), ...(pending && {execution_links_pending:true as const})};
}
