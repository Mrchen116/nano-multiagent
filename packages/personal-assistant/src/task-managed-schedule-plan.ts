import { MAX_TASK_WAIT_MS, type AgentConfiguration } from '@nano/product-contracts';
import type { NodeStore, TaskManagedScheduleOpEntry, TaskManagedScheduleRow } from './store.js';

const MAX_SCHEDULE_TITLE_LENGTH = 80;
const ISO_OFFSET_OR_Z = /(?:Z|[+-]\d{2}:?\d{2})$/i;

export type JsonObj = Record<string, unknown>;

export interface TaskManagedScheduleInput {
  at?: string;
  rrule?: string;
  title?: string;
  prompt?: string;
}

export interface ManagedScheduleSummary {
  node_id: string;
  action: 'created' | 'updated' | 'deleted';
  schedule_id: string;
  scheduled_at?: string;
  scheduled_at_local?: string;
}

export interface ScheduleGuardResult {
  allowed: boolean;
  code?: string;
  graph_id?: string;
  node_id?: string;
  message?: string;
}

/** Structured validation/guard failure returned cleanly to the Agent tool caller. */
export class TaskManagedScheduleError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'TaskManagedScheduleError';
  }
}

export interface PlannedScheduleSpec {
  nodeKey: string;
  opKind: 'create' | 'update';
  nodeId?: string;
  clientRef?: string;
  existingRow?: TaskManagedScheduleRow;
  title: string;
  prompt: string;
  rrule: string;
}

export interface PreparedTaskSchedulePlan {
  action: 'create' | 'apply' | 'delete';
  agentId: string;
  sessionId: string;
  requestKey: string;
  conversationId: string;
  graphId?: string;
  /** Arguments prepared for IM (pure-text edits have existing schedule_id backfilled; PA prepare retains wait.schedule). */
  preparedArgs: Record<string, unknown>;
  /** Whether any node in args declared `wait.schedule` (object or null). */
  hasScheduleIntent: boolean;
  specs: PlannedScheduleSpec[];
  postCommitDeletes: TaskManagedScheduleRow[];
}

export interface MaterializedTaskSchedules {
  plan: PreparedTaskSchedulePlan;
  /** Arguments with transient `wait.schedule` stripped and `wait.schedule_id` injected for direct `task_graph.command`. */
  directArgs: Record<string, unknown>;
  /** Mapping of deterministic `nodeKey` ('root' | 'op:<i>') -> schedule_id for `pa.action.commit`. */
  resolvedManagedSchedules: Record<string, string>;
  /** Node IDs rescheduled in place so IM `prepareWaits` forces live inspection instead of preserving stale next_check_at. */
  forceWaitInspectNodeIds: string[];
  entries: TaskManagedScheduleOpEntry[];
  reusedPreparedOp: boolean;
  /** True when materialize/replay reused an already-committed op ledger entry (never rolled back on retry error). */
  reusedCommittedOp?: boolean;
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function asObject(value: unknown): JsonObj | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObj) : undefined;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function isValidTimeZone(timeZone: string | undefined): timeZone is string {
  if (!timeZone || !timeZone.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Convert an ISO 8601 instant with explicit offset or `Z` into a one-shot RFC 5545 RRULE.
 *
 * Args:
 *   atIso: ISO timestamp string carrying an explicit timezone offset or `Z`.
 *   ownerTimeZone: Optional IANA timezone for local DTSTART formatting.
 *   nowMs: Reference epoch milliseconds for future and 180-day bounds.
 * Returns:
 *   Normalized `DTSTART...\\nRRULE:FREQ=DAILY;COUNT=1` string.
 */
export function convertAtToOneShotRRule(atIso: string, ownerTimeZone: string | undefined, nowMs: number): string {
  const trimmed = atIso.trim();
  if (!trimmed || !ISO_OFFSET_OR_Z.test(trimmed)) {
    throw new TaskManagedScheduleError(
      'invalid_arguments',
      'wait.schedule.at must be an ISO 8601 timestamp with an explicit timezone offset or Z.',
    );
  }
  const targetMs = Date.parse(trimmed);
  if (!Number.isFinite(targetMs)) {
    throw new TaskManagedScheduleError('invalid_arguments', 'wait.schedule.at must be a valid ISO 8601 timestamp.');
  }
  if (!(targetMs > nowMs)) {
    throw new TaskManagedScheduleError('not_future', 'wait.schedule.at must be strictly in the future.');
  }
  if (targetMs > nowMs + MAX_TASK_WAIT_MS) {
    throw new TaskManagedScheduleError('task_wait_schedule_too_late', 'wait.schedule.at must be within 180 days.');
  }
  const date = new Date(targetMs);
  if (isValidTimeZone(ownerTimeZone)) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: ownerTimeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? '00';
    const localStamp = `${get('year')}${get('month')}${get('day')}T${get('hour')}${get('minute')}${get('second')}`;
    return `DTSTART;TZID=${ownerTimeZone}:${localStamp}\nRRULE:FREQ=DAILY;COUNT=1`;
  }
  const utcStamp = `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`;
  return `DTSTART:${utcStamp}\nRRULE:FREQ=DAILY;COUNT=1`;
}

function buildScheduleTitle(explicit: unknown, fallbackTitle: string | undefined): string {
  const candidate = typeof explicit === 'string' && explicit.trim()
    ? explicit.trim()
    : (fallbackTitle?.trim() || 'Task reminder');
  return candidate.replace(/\s+/g, ' ').slice(0, MAX_SCHEDULE_TITLE_LENGTH);
}

function buildSchedulePrompt(explicit: unknown, nodeTitle: string | undefined, wait: JsonObj): string {
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
  const title = nodeTitle?.trim();
  const reason = typeof wait.reason === 'string' ? wait.reason.trim() : '';
  const condition = typeof wait.condition === 'string' ? wait.condition.trim() : '';
  const lines = [
    title ? `Check waiting task "${title}".` : 'Check the associated waiting task.',
    ...(reason ? [`Waiting reason: ${reason}`] : []),
    ...(condition ? [`Condition: ${condition}`] : []),
    'Verify the latest task state, Inbox messages, and cited source_message_ids before acting or updating the task via task_graph.',
  ];
  return lines.join(' ');
}

function scheduleCapabilityEnabled(config: AgentConfiguration | undefined): boolean {
  if (!config) return false;
  if (config.features?.cron_scheduling === false && config.toolAllowlist && !config.toolAllowlist.includes('schedule_create')) {
    return false;
  }
  return true;
}

/** Check whether a raw `task_graph` command declares any `wait.schedule` field (object or null). */
export function taskCommandHasWaitSchedule(action: string, args: JsonObj): boolean {
  if (action === 'create') {
    const wait = asObject(args.wait);
    if (wait && Object.prototype.hasOwnProperty.call(wait, 'schedule')) return true;
  }
  if (Array.isArray(args.operations)) {
    for (const rawOp of args.operations) {
      const op = asObject(rawOp);
      if (!op) continue;
      if (op.op === 'add_task') {
        const wait = asObject(op.wait);
        if (wait && Object.prototype.hasOwnProperty.call(wait, 'schedule')) return true;
      } else if (op.op === 'update_task') {
        const patch = asObject(op.patch);
        const wait = asObject(patch?.wait);
        if (wait && Object.prototype.hasOwnProperty.call(wait, 'schedule')) return true;
      }
    }
  }
  return false;
}

/**
 * Validate `wait.schedule` inputs, backfill existing managed `schedule_id` on pure-text edits,
 * and collect any post-commit deletions before sending to IM or PA review.
 */
export function buildTaskSchedulePlan(
  store: Pick<NodeStore, 'ownerTimezone' | 'managedScheduleForTask' | 'listManagedSchedules'>,
  nowMs: number,
  input: {
    agentId: string;
    sessionId: string;
    rootSessionId: string;
    action: 'create' | 'apply' | 'delete';
    args: JsonObj;
    conversationId: string;
    config?: AgentConfiguration;
  },
): PreparedTaskSchedulePlan {
  const { agentId, sessionId, rootSessionId, action, conversationId, config } = input;
  const preparedArgs = cloneJson(input.args);
  const requestKey = typeof preparedArgs.request_key === 'string' ? preparedArgs.request_key : '';
  const graphId = typeof preparedArgs.graph_id === 'string' ? preparedArgs.graph_id : undefined;
  const isSubagent = sessionId !== rootSessionId;
  const specs: PlannedScheduleSpec[] = [];
  const postCommitDeleteMap = new Map<string, TaskManagedScheduleRow>();
  const scheduledTargets = new Set<string>();
  let hasScheduleIntent = false;

  const queueDelete = (row: TaskManagedScheduleRow | undefined) => {
    if (row) postCommitDeleteMap.set(row.scheduleId, row);
  };

  const parseWaitSlot = (slot: {
    nodeKey: string;
    targetKey: string;
    wait: JsonObj;
    status?: unknown;
    nodeTitle?: string;
    nodeId?: string;
    clientRef?: string;
    existingRow?: TaskManagedScheduleRow;
  }) => {
    const { nodeKey, targetKey, wait, status, nodeTitle, nodeId, clientRef, existingRow } = slot;
    const hasScheduleKey = Object.prototype.hasOwnProperty.call(wait, 'schedule');
    if (hasScheduleKey) {
      hasScheduleIntent = true;
      if (isSubagent) {
        throw new TaskManagedScheduleError(
          'subagent_session',
          'A delegated subagent cannot create or modify task-managed schedules; report back to the main Agent.',
        );
      }
      const rawSchedule = wait.schedule;
      if (rawSchedule === null) {
        if (wait.schedule_id !== undefined && wait.schedule_id !== null) {
          throw new TaskManagedScheduleError(
            'invalid_arguments',
            'wait.schedule=null cannot be combined with wait.schedule_id.',
          );
        }
        queueDelete(existingRow);
        return;
      }
      if (rawSchedule === undefined) {
        delete wait.schedule;
        if (existingRow && !Object.prototype.hasOwnProperty.call(wait, 'schedule_id') && (status === undefined || status === 'waiting')) {
          wait.schedule_id = existingRow.scheduleId;
        }
        return;
      }
      if (!scheduleCapabilityEnabled(config)) {
        throw new TaskManagedScheduleError('schedule_disabled', 'Scheduled reminders are disabled for this Agent.');
      }
      if (wait.schedule_id !== undefined && wait.schedule_id !== null && String(wait.schedule_id).trim() !== '') {
        throw new TaskManagedScheduleError(
          'invalid_arguments',
          'Specify either wait.schedule or wait.schedule_id, not both.',
        );
      }
      if (status !== undefined && status !== 'waiting') {
        throw new TaskManagedScheduleError(
          'invalid_arguments',
          'wait.schedule is only allowed when status is "waiting".',
        );
      }
      const schedObj = asObject(rawSchedule);
      if (!schedObj) {
        throw new TaskManagedScheduleError('invalid_arguments', 'wait.schedule must be an object or null.');
      }
      for (const key of Object.keys(schedObj)) {
        if (!['at', 'rrule', 'title', 'prompt'].includes(key)) {
          throw new TaskManagedScheduleError('invalid_arguments', `Unknown field in wait.schedule: ${key}`);
        }
      }
      const hasAt = typeof schedObj.at === 'string' && schedObj.at.trim().length > 0;
      const hasRRule = typeof schedObj.rrule === 'string' && schedObj.rrule.trim().length > 0;
      if (schedObj.at !== undefined && typeof schedObj.at !== 'string') {
        throw new TaskManagedScheduleError('invalid_arguments', 'wait.schedule.at must be an ISO 8601 string.');
      }
      if (schedObj.rrule !== undefined && typeof schedObj.rrule !== 'string') {
        throw new TaskManagedScheduleError('invalid_arguments', 'wait.schedule.rrule must be an RFC 5545 string.');
      }
      if (hasAt === hasRRule) {
        throw new TaskManagedScheduleError(
          'invalid_arguments',
          'wait.schedule must specify exactly one of "at" or "rrule".',
        );
      }
      if (schedObj.title !== undefined && typeof schedObj.title !== 'string') {
        throw new TaskManagedScheduleError('invalid_arguments', 'wait.schedule.title must be a string.');
      }
      if (schedObj.prompt !== undefined && typeof schedObj.prompt !== 'string') {
        throw new TaskManagedScheduleError('invalid_arguments', 'wait.schedule.prompt must be a string.');
      }
      if (scheduledTargets.has(targetKey)) {
        throw new TaskManagedScheduleError(
          'invalid_arguments',
          `Duplicate wait.schedule declaration for the same task node (${targetKey}) in one batch.`,
        );
      }
      scheduledTargets.add(targetKey);
      const rrule = hasAt
        ? convertAtToOneShotRRule(String(schedObj.at), store.ownerTimezone, nowMs)
        : String(schedObj.rrule).trim();
      specs.push({
        nodeKey,
        opKind: existingRow ? 'update' : 'create',
        ...(nodeId ? { nodeId } : {}),
        ...(clientRef ? { clientRef } : {}),
        ...(existingRow ? { existingRow } : {}),
        title: buildScheduleTitle(schedObj.title, nodeTitle),
        prompt: buildSchedulePrompt(schedObj.prompt, nodeTitle, wait),
        rrule,
      });
      return;
    }

    // Pure-text / condition apply on a managed waiting node: preserve schedule_id unless explicitly cleared or leaving waiting.
    if (existingRow) {
      if (status !== undefined && status !== 'waiting') {
        queueDelete(existingRow);
      } else if (Object.prototype.hasOwnProperty.call(wait, 'schedule_id') && wait.schedule_id === null) {
        queueDelete(existingRow);
      } else if (!Object.prototype.hasOwnProperty.call(wait, 'schedule_id') || wait.schedule_id === undefined) {
        wait.schedule_id = existingRow.scheduleId;
      } else if (typeof wait.schedule_id === 'string' && wait.schedule_id !== existingRow.scheduleId) {
        queueDelete(existingRow);
      }
    }
  };

  if (action === 'create') {
    const rootWait = asObject(preparedArgs.wait);
    if (rootWait) {
      parseWaitSlot({
        nodeKey: 'root',
        targetKey: 'n1',
        wait: rootWait,
        status: preparedArgs.status,
        nodeTitle: typeof preparedArgs.title === 'string' ? preparedArgs.title : undefined,
        nodeId: 'n1',
      });
    }
  }

  if ((action === 'create' || action === 'apply') && Array.isArray(preparedArgs.operations)) {
    const addedTitleByRef = new Map<string, string>();
    for (let i = 0; i < preparedArgs.operations.length; i += 1) {
      const op = asObject(preparedArgs.operations[i]);
      if (!op) continue;
      if (op.op === 'add_task') {
        const clientRef = typeof op.client_ref === 'string' ? op.client_ref : undefined;
        const title = typeof op.title === 'string' ? op.title : undefined;
        if (clientRef && title) addedTitleByRef.set(clientRef, title);
        const wait = asObject(op.wait);
        if (wait) {
          parseWaitSlot({
            nodeKey: `op:${i}`,
            targetKey: clientRef ? `@${clientRef}` : `op:${i}`,
            wait,
            status: op.status,
            nodeTitle: title,
            clientRef,
          });
        }
      } else if (op.op === 'update_task') {
        const rawNodeId = typeof op.node_id === 'string' ? op.node_id : undefined;
        const patch = asObject(op.patch);
        if (!rawNodeId || !patch) continue;
        const isClientRef = rawNodeId.startsWith('@');
        const existingRow = graphId && !isClientRef
          ? store.managedScheduleForTask(agentId, graphId, rawNodeId)
          : undefined;
        const patchStatus = patch.status;
        const patchTitle = typeof patch.title === 'string'
          ? patch.title
          : (isClientRef ? addedTitleByRef.get(rawNodeId.slice(1)) : undefined);
        if (patchStatus !== undefined && patchStatus !== 'waiting') {
          queueDelete(existingRow);
        }
        if (patch.wait === null) {
          queueDelete(existingRow);
        }
        const patchWait = asObject(patch.wait);
        if (patchWait) {
          parseWaitSlot({
            nodeKey: `op:${i}`,
            targetKey: rawNodeId,
            wait: patchWait,
            status: patchStatus,
            nodeTitle: patchTitle,
            nodeId: isClientRef ? undefined : rawNodeId,
            clientRef: isClientRef ? rawNodeId.slice(1) : undefined,
            existingRow,
          });
        }
      } else if (op.op === 'set_assignee' && graphId && typeof op.node_id === 'string' && !op.node_id.startsWith('@')) {
        const existingRow = store.managedScheduleForTask(agentId, graphId, op.node_id);
        const assignee = asObject(op.assignee);
        if (existingRow && !(assignee?.type === 'agent' && assignee?.id === agentId)) {
          queueDelete(existingRow);
        }
      }
    }
  }

  if (action === 'delete' && graphId) {
    const targetNodeId = typeof preparedArgs.node_id === 'string' ? preparedArgs.node_id : undefined;
    for (const row of store.listManagedSchedules(agentId)) {
      if (row.graphId !== graphId) continue;
      if (!targetNodeId || row.nodeId === targetNodeId) {
        queueDelete(row);
      }
    }
  }

  return {
    action,
    agentId,
    sessionId,
    requestKey,
    conversationId,
    ...(graphId ? { graphId } : {}),
    preparedArgs,
    hasScheduleIntent,
    specs,
    postCommitDeletes: [...postCommitDeleteMap.values()],
  };
}

/** Locate the mutable `wait` object for a deterministic `nodeKey` (`root` or `op:<i>`). */
export function locateWaitSlot(args: JsonObj, nodeKey: string): JsonObj | undefined {
  if (nodeKey === 'root') return asObject(args.wait);
  if (nodeKey.startsWith('op:') && Array.isArray(args.operations)) {
    const idx = Number(nodeKey.slice(3));
    const op = asObject(args.operations[idx]);
    if (!op) return undefined;
    if (op.op === 'add_task') return asObject(op.wait);
    if (op.op === 'update_task') return asObject(asObject(op.patch)?.wait);
  }
  return undefined;
}

/** Strip explicit `wait.schedule: null` cancellation directives from direct IM args. */
export function stripNullSchedules(args: JsonObj): void {
  const stripWait = (wait: JsonObj | undefined) => {
    if (!wait || !Object.prototype.hasOwnProperty.call(wait, 'schedule')) return;
    if (wait.schedule === null) {
      delete wait.schedule;
      delete wait.schedule_id;
    }
  };
  stripWait(asObject(args.wait));
  if (Array.isArray(args.operations)) {
    for (const rawOp of args.operations) {
      const op = asObject(rawOp);
      if (!op) continue;
      if (op.op === 'add_task') stripWait(asObject(op.wait));
      else if (op.op === 'update_task') stripWait(asObject(asObject(op.patch)?.wait));
    }
  }
}
