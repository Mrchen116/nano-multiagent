import { randomUUID } from 'node:crypto';
import type { ProtocolFrame } from '@nano/channels';
import { MAX_TASK_WAIT_MS, type AgentConfiguration, type RuntimePort, type TaskResponsibility } from '@nano/product-contracts';
import type { ScheduleOutput } from '@nano/product-contracts/runtime-rpc';
import type { NodeStore, TaskManagedScheduleOpEntry, TaskManagedScheduleRow } from './store.js';

const MAX_SCHEDULE_TITLE_LENGTH = 80;
const PREPARED_OP_RECOVERY_GRACE_MS = 60_000;
const ISO_OFFSET_OR_Z = /(?:Z|[+-]\d{2}:?\d{2})$/i;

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

interface PlannedScheduleSpec {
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

interface Options {
  nodeId: string;
  agents: AgentConfiguration[];
  store: NodeStore;
  runtime: RuntimePort;
  relay: { request(type: string, payload: Record<string, unknown>): Promise<ProtocolFrame> };
  clockNow?: () => number;
  onError?: (error: unknown) => void;
}

type Obj = Record<string, unknown>;

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function asObject(value: unknown): Obj | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : undefined;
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

function buildSchedulePrompt(explicit: unknown, nodeTitle: string | undefined, wait: Obj): string {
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
export function taskCommandHasWaitSchedule(action: string, args: Obj): boolean {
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
 * Node-side orchestrator for single-entry task-managed schedules.
 *
 * Materializes `wait.schedule` into native local schedules via `schedule.command`, enforces
 * `schedule_edit` guardrails via `NodeStore`, guarantees failure rollback and `request_key`
 * idempotency, and reconciles UI-triggered closures/deletions across Global and SingleThread.
 */
export class TaskManagedSchedules {
  private now: () => number;
  private readonly inFlightRequestKeys = new Set<string>();
  private readonly inFlightNodes = new Set<string>();

  constructor(private readonly options: Options) {
    this.now = options.clockNow ?? (() => Date.now());
  }

  /** Switch time validation and recovery grace checks onto a logical clock. */
  useClock(now: () => number): void {
    this.now = now;
  }

  /** Guard `schedule_edit` against direct mutation or deletion of task-managed schedules. */
  guardScheduleEdit(agentId: string, scheduleId: string): ScheduleGuardResult {
    const row = this.options.store.managedScheduleById(agentId, scheduleId);
    if (!row) return { allowed: true };
    return {
      allowed: false,
      code: 'task_managed_schedule',
      graph_id: row.graphId,
      node_id: row.nodeId,
      message: `Schedule ${scheduleId} is managed by task ${row.graphId}/${row.nodeId}. Use task_graph to reschedule, cancel, or close the task instead.`,
    };
  }

  /** Remove managed registration when a human explicitly deletes a schedule from host UI. */
  handleHumanScheduleDeleted(agentId: string, scheduleId: string): void {
    this.options.store.deleteManagedSchedule(agentId, scheduleId);
  }

  /**
   * Validate `wait.schedule` inputs, backfill existing managed `schedule_id` on pure-text edits,
   * and collect any post-commit deletions before sending to IM or PA review.
   */
  preparePlan(input: {
    agentId: string;
    sessionId: string;
    rootSessionId: string;
    action: 'create' | 'apply' | 'delete';
    args: Obj;
    conversationId: string;
    config?: AgentConfiguration;
  }): PreparedTaskSchedulePlan {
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
      wait: Obj;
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
          ? convertAtToOneShotRRule(String(schedObj.at), this.options.store.ownerTimezone, this.now())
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
            ? this.options.store.managedScheduleForTask(agentId, graphId, rawNodeId)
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
          const existingRow = this.options.store.managedScheduleForTask(agentId, graphId, op.node_id);
          const assignee = asObject(op.assignee);
          if (existingRow && !(assignee?.type === 'agent' && assignee?.id === agentId)) {
            queueDelete(existingRow);
          }
        }
      }
    }

    if (action === 'delete' && graphId) {
      const targetNodeId = typeof preparedArgs.node_id === 'string' ? preparedArgs.node_id : undefined;
      for (const row of this.options.store.listManagedSchedules(agentId)) {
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

  /**
   * Create or update local native schedules for a validated (or PA-approved) plan.
   *
   * Reuses any previously prepared ledger entry for `(agentId, requestKey)` so retries after
   * `write_outcome_unknown` preserve IM's `operation_hash` deterministically.
   */
  async materialize(plan: PreparedTaskSchedulePlan): Promise<MaterializedTaskSchedules> {
    const directArgs = cloneJson(plan.preparedArgs);
    const resolvedManagedSchedules: Record<string, string> = {};
    const forceWaitInspectNodeIds: string[] = [];
    const entries: TaskManagedScheduleOpEntry[] = [];

    const inflightKey = plan.requestKey ? `${plan.agentId}:${plan.requestKey}` : '';
    if (inflightKey) this.inFlightRequestKeys.add(inflightKey);
    for (const spec of plan.specs) {
      if (plan.graphId && spec.nodeId) {
        this.inFlightNodes.add(`${plan.agentId}:${plan.graphId}:${spec.nodeId}`);
      }
    }
    for (const del of plan.postCommitDeletes) {
      this.inFlightNodes.add(`${plan.agentId}:${del.graphId}:${del.nodeId}`);
    }

    const applyToDirectArgs = (nodeKey: string, scheduleId: string | null) => {
      const wait = this.locateWaitSlot(directArgs, nodeKey);
      if (!wait) return;
      delete wait.schedule;
      delete wait.next_check_at;
      delete wait.owner_agent_id;
      delete wait.session_id;
      if (scheduleId === null) {
        delete wait.schedule_id;
      } else {
        wait.schedule_id = scheduleId;
      }
    };

    // Strip any `wait.schedule: null` in directArgs immediately.
    this.stripNullSchedules(directArgs);

    if (plan.specs.length === 0) {
      return {
        plan,
        directArgs,
        resolvedManagedSchedules,
        forceWaitInspectNodeIds,
        entries,
        reusedPreparedOp: false,
      };
    }

    const existingOp = plan.requestKey
      ? this.options.store.managedScheduleOp(plan.agentId, plan.requestKey)
      : undefined;
    if (
      existingOp
      && (existingOp.state === 'prepared' || existingOp.state === 'committed')
      && existingOp.entries.length === plan.specs.length
    ) {
      const byKey = new Map(existingOp.entries.map(e => [e.nodeKey, e]));
      if (plan.specs.every(s => byKey.has(s.nodeKey))) {
        for (const spec of plan.specs) {
          const entry = byKey.get(spec.nodeKey)!;
          resolvedManagedSchedules[spec.nodeKey] = entry.scheduleId;
          applyToDirectArgs(spec.nodeKey, entry.scheduleId);
          if (entry.opKind === 'update' && entry.nodeId) {
            forceWaitInspectNodeIds.push(entry.nodeId);
          }
          entries.push(entry);
        }
        return {
          plan,
          directArgs,
          resolvedManagedSchedules,
          forceWaitInspectNodeIds,
          entries,
          reusedPreparedOp: true,
          reusedCommittedOp: existingOp.state === 'committed',
        };
      }
    }

    const nowIso = new Date(this.now()).toISOString();
    try {
      for (const spec of plan.specs) {
        if (spec.opKind === 'update' && spec.existingRow) {
          const existing = spec.existingRow;
          const viewed = await this.options.runtime.request('schedule.command', {
            agentId: plan.agentId,
            sessionId: existing.sessionId,
            action: 'view',
            args: { id: existing.scheduleId },
          }) as ScheduleOutput<'view'> & { code?: string; message?: string; rrule?: string; active?: boolean };
          const canUpdateInPlace = viewed && !('code' in viewed && viewed.code) && typeof viewed.id === 'string';
          if (canUpdateInPlace) {
            const prevRRule = typeof (viewed as { rrule?: unknown }).rrule === 'string'
              ? String((viewed as { rrule?: unknown }).rrule)
              : undefined;
            const prevSnapshot = prevRRule
              ? {
                  title: String((viewed as { title?: unknown }).title ?? spec.title),
                  prompt: String((viewed as { prompt?: unknown }).prompt ?? spec.prompt),
                  rrule: prevRRule,
                  active: (viewed as { status?: unknown }).status !== 'paused',
                }
              : undefined;
            const edited = await this.options.runtime.request('schedule.command', {
              agentId: plan.agentId,
              sessionId: existing.sessionId,
              action: 'edit',
              args: {
                id: existing.scheduleId,
                action: 'update',
                title: spec.title,
                prompt: spec.prompt,
                rrule: spec.rrule,
                active: true,
              },
            }) as (ScheduleOutput<'edit'> & { code?: string; message?: string; scheduledAt?: string; scheduledAtLocal?: string });
            if (edited && typeof edited.code === 'string') {
              throw new TaskManagedScheduleError(edited.code, edited.message ?? 'Failed to reschedule managed reminder.');
            }
            const scheduledAt = typeof edited?.scheduledAt === 'string' ? edited.scheduledAt : undefined;
            if (scheduledAt && Date.parse(scheduledAt) > this.now() + MAX_TASK_WAIT_MS) {
              if (prevSnapshot) {
                await this.tryRestoreSchedule(plan.agentId, existing.sessionId, existing.scheduleId, prevSnapshot);
              }
              throw new TaskManagedScheduleError('task_wait_schedule_too_late', 'Task waiting schedule must be within 180 days.');
            }
            const entry: TaskManagedScheduleOpEntry = {
              nodeKey: spec.nodeKey,
              opKind: 'update',
              conversationId: plan.conversationId,
              ...(plan.graphId ? { graphId: plan.graphId } : {}),
              ...(spec.nodeId ? { nodeId: spec.nodeId } : {}),
              scheduleId: existing.scheduleId,
              sessionId: existing.sessionId,
              ...(scheduledAt ? { scheduledAt } : {}),
              ...(typeof edited?.scheduledAtLocal === 'string' ? { scheduledAtLocal: edited.scheduledAtLocal } : {}),
              ...(prevSnapshot ? { previousSnapshot: prevSnapshot } : {}),
            };
            entries.push(entry);
            resolvedManagedSchedules[spec.nodeKey] = existing.scheduleId;
            applyToDirectArgs(spec.nodeKey, existing.scheduleId);
            if (spec.nodeId) forceWaitInspectNodeIds.push(spec.nodeId);
            continue;
          }
        }

        const created = await this.options.runtime.request('schedule.command', {
          agentId: plan.agentId,
          sessionId: plan.sessionId,
          action: 'create',
          args: {
            title: spec.title,
            prompt: spec.prompt,
            rrule: spec.rrule,
          },
        }) as (ScheduleOutput<'create'> & { code?: string; message?: string; id?: string; scheduledAt?: string; scheduledAtLocal?: string });
        if (!created || typeof created.code === 'string' || typeof created.id !== 'string') {
          throw new TaskManagedScheduleError(
            typeof created?.code === 'string' ? created.code : 'schedule_create_failed',
            typeof created?.message === 'string' ? created.message : 'Failed to create task-managed schedule.',
          );
        }
        const scheduledAt = typeof created.scheduledAt === 'string' ? created.scheduledAt : undefined;
        if (scheduledAt && Date.parse(scheduledAt) > this.now() + MAX_TASK_WAIT_MS) {
          await this.tryDeleteSchedule(plan.agentId, plan.sessionId, created.id);
          throw new TaskManagedScheduleError('task_wait_schedule_too_late', 'Task waiting schedule must be within 180 days.');
        }
        const entry: TaskManagedScheduleOpEntry = {
          nodeKey: spec.nodeKey,
          opKind: 'create',
          conversationId: plan.conversationId,
          ...(plan.graphId ? { graphId: plan.graphId } : {}),
          ...(spec.nodeId ? { nodeId: spec.nodeId } : {}),
          ...(spec.clientRef ? { clientRef: spec.clientRef } : {}),
          scheduleId: created.id,
          sessionId: plan.sessionId,
          ...(scheduledAt ? { scheduledAt } : {}),
          ...(typeof created.scheduledAtLocal === 'string' ? { scheduledAtLocal: created.scheduledAtLocal } : {}),
        };
        entries.push(entry);
        resolvedManagedSchedules[spec.nodeKey] = created.id;
        applyToDirectArgs(spec.nodeKey, created.id);
      }

      if (plan.requestKey) {
        this.options.store.saveManagedScheduleOp({
          agentId: plan.agentId,
          requestKey: plan.requestKey,
          state: 'prepared',
          entries,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
      return {
        plan,
        directArgs,
        resolvedManagedSchedules,
        forceWaitInspectNodeIds,
        entries,
        reusedPreparedOp: false,
      };
    } catch (error) {
      await this.rollbackEntries(plan.agentId, entries);
      this.releaseInFlight(plan);
      throw error;
    }
  }

  /**
   * Persist committed managed-schedule ownership, delete superseded/leaving schedules,
   * and return the `managed_schedules` summary array for the tool response.
   */
  async commit(materialized: MaterializedTaskSchedules, imResult: Obj | undefined): Promise<ManagedScheduleSummary[]> {
    const { plan, entries } = materialized;
    const nowIso = new Date(this.now()).toISOString();
    const graphId = typeof imResult?.graph_id === 'string' ? imResult.graph_id : plan.graphId;
    const convObj = asObject(imResult?.conversation);
    const conversationId = typeof imResult?.conversation_id === 'string'
      ? imResult.conversation_id
      : (typeof convObj?.id === 'string' ? convObj.id : plan.conversationId);
    const clientRefs = asObject(imResult?.client_refs) ?? {};
    const summaries: ManagedScheduleSummary[] = [];
    const activeScheduleIds = new Set<string>();

    try {
      for (const entry of entries) {
        const resolvedNodeId = entry.nodeId
          ?? (entry.clientRef && typeof clientRefs[entry.clientRef] === 'string' ? String(clientRefs[entry.clientRef]) : undefined)
          ?? (entry.nodeKey === 'root' ? 'n1' : undefined);
        if (graphId && resolvedNodeId) {
          this.options.store.saveManagedSchedule({
            scheduleId: entry.scheduleId,
            agentId: plan.agentId,
            sessionId: entry.sessionId,
            conversationId,
            graphId,
            nodeId: resolvedNodeId,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
          activeScheduleIds.add(entry.scheduleId);
          summaries.push({
            node_id: resolvedNodeId,
            action: entry.opKind === 'update' ? 'updated' : 'created',
            schedule_id: entry.scheduleId,
            ...(entry.scheduledAt ? { scheduled_at: entry.scheduledAt } : {}),
            ...(entry.scheduledAtLocal ? { scheduled_at_local: entry.scheduledAtLocal } : {}),
          });
        }
      }

      if (plan.requestKey && entries.length > 0) {
        this.options.store.saveManagedScheduleOp({
          agentId: plan.agentId,
          requestKey: plan.requestKey,
          state: 'committed',
          entries,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }

      const postDeletes = new Map<string, TaskManagedScheduleRow>();
      for (const row of plan.postCommitDeletes) {
        postDeletes.set(row.scheduleId, row);
      }
      if (plan.action === 'delete' && plan.graphId && Array.isArray(imResult?.deleted_ids)) {
        const deletedIds = new Set(imResult.deleted_ids.filter((id): id is string => typeof id === 'string'));
        for (const row of this.options.store.listManagedSchedules(plan.agentId)) {
          if (row.graphId === plan.graphId && deletedIds.has(row.nodeId)) {
            postDeletes.set(row.scheduleId, row);
          }
        }
      }
      for (const row of postDeletes.values()) {
        if (activeScheduleIds.has(row.scheduleId)) continue;
        const deleted = await this.tryDeleteSchedule(plan.agentId, row.sessionId, row.scheduleId);
        if (deleted) {
          this.options.store.deleteManagedSchedule(plan.agentId, row.scheduleId);
          summaries.push({
            node_id: row.nodeId,
            action: 'deleted',
            schedule_id: row.scheduleId,
          });
        }
      }
      return summaries;
    } finally {
      this.releaseInFlight(plan);
    }
  }

  /**
   * Build a read-only materialization view for an already-confirmed PA replay.
   *
   * Never mints or mutates local schedules: reuses matching ledger entries if present so
   * ownership rows remain intact and idempotent post-commit deletes can still finish.
   */
  materializeForConfirmedReplay(plan: PreparedTaskSchedulePlan): MaterializedTaskSchedules {
    const directArgs = cloneJson(plan.preparedArgs);
    const resolvedManagedSchedules: Record<string, string> = {};
    const entries: TaskManagedScheduleOpEntry[] = [];
    const existingOp = plan.requestKey
      ? this.options.store.managedScheduleOp(plan.agentId, plan.requestKey)
      : undefined;
    if (
      existingOp
      && (existingOp.state === 'prepared' || existingOp.state === 'committed')
      && existingOp.entries.length === plan.specs.length
    ) {
      const byKey = new Map(existingOp.entries.map(e => [e.nodeKey, e]));
      if (plan.specs.every(s => byKey.has(s.nodeKey))) {
        for (const spec of plan.specs) {
          const entry = byKey.get(spec.nodeKey)!;
          resolvedManagedSchedules[spec.nodeKey] = entry.scheduleId;
          entries.push(entry);
        }
      }
    }
    return {
      plan,
      directArgs,
      resolvedManagedSchedules,
      forceWaitInspectNodeIds: [],
      entries,
      reusedPreparedOp: entries.length > 0,
      reusedCommittedOp: existingOp?.state === 'committed',
    };
  }

  /**
   * Roll back newly created or edited local schedules after a definitive IM rejection or PA commit failure.
   * Do NOT call on `write_outcome_unknown` — keep ledger `prepared` so retries reuse identical `schedule_id`s.
   */
  async rollback(materialized: MaterializedTaskSchedules): Promise<void> {
    const { plan, entries, reusedCommittedOp } = materialized;
    try {
      if (reusedCommittedOp) return;
      await this.rollbackEntries(plan.agentId, entries);
      if (plan.requestKey && entries.length > 0) {
        const nowIso = new Date(this.now()).toISOString();
        this.options.store.saveManagedScheduleOp({
          agentId: plan.agentId,
          requestKey: plan.requestKey,
          state: 'rolled_back',
          entries,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
    } finally {
      this.releaseInFlight(plan);
    }
  }

  /** Release in-flight tracking without rolling back (used on `write_outcome_unknown`). */
  markOutcomeUnknown(materialized: MaterializedTaskSchedules): void {
    this.releaseInFlight(materialized.plan);
  }

  /**
   * Reconcile managed schedules against IM's authoritative active waiting snapshot.
   *
   * Promotes any crash-interrupted `prepared` ledger rows that actually committed on IM,
   * reclaims expired orphan `prepared` schedules, and deletes managed schedules whose owning
   * tasks left `waiting` or were deleted (including human Web/iOS UI actions).
   */
  async reconcileAgent(agentId: string): Promise<{ promoted: number; deleted: number }> {
    if (!this.options.store.lifecycle.allowed(agentId)) return { promoted: 0, deleted: 0 };
    const config = this.options.agents.find(agent => agent.agentId === agentId);
    if (!config) return { promoted: 0, deleted: 0 };
    const rows = this.options.store.listManagedSchedules(agentId);
    const pendingOps = this.options.store.listPreparedManagedScheduleOps(agentId);
    if (rows.length === 0 && pendingOps.length === 0) return { promoted: 0, deleted: 0 };

    const activeByScheduleId = new Map<string, TaskResponsibility>();
    const activeByTaskKey = new Map<string, TaskResponsibility>();
    const verifiedConversations = new Set<string>();
    let globalVerified = false;

    const recordItems = (items: TaskResponsibility[]) => {
      for (const item of items) {
        if (item.status !== 'waiting' || !item.wait?.schedule_id) continue;
        activeByScheduleId.set(item.wait.schedule_id, item);
        activeByTaskKey.set(`${item.graph_id}:${item.node_id}`, item);
      }
    };

    if (config.mode === 'global') {
      try {
        const frame = await this.options.relay.request('task.execution.snapshot', {
          node_id: this.options.nodeId,
          agent_id: agentId,
          request_id: randomUUID(),
        });
        if (!this.options.store.lifecycle.allowed(agentId)) return { promoted: 0, deleted: 0 };
        if (!frame.payload.ok) return { promoted: 0, deleted: 0 };
        const items = ((frame.payload.result as { items?: TaskResponsibility[] } | undefined)?.items ?? []);
        recordItems(items);
        globalVerified = true;
      } catch {
        return { promoted: 0, deleted: 0 };
      }
    } else {
      const conversationIds = new Set<string>();
      for (const row of rows) if (row.conversationId) conversationIds.add(row.conversationId);
      for (const op of pendingOps) {
        for (const entry of op.entries) if (entry.conversationId) conversationIds.add(entry.conversationId);
      }
      for (const conversationId of conversationIds) {
        if (!this.options.store.lifecycle.allowed(agentId)) return { promoted: 0, deleted: 0 };
        try {
          const frame = await this.options.relay.request('task.execution.snapshot', {
            node_id: this.options.nodeId,
            agent_id: agentId,
            conversation_id: conversationId,
            request_id: randomUUID(),
          });
          if (!this.options.store.lifecycle.allowed(agentId)) return { promoted: 0, deleted: 0 };
          if (!frame.payload.ok) continue;
          const items = ((frame.payload.result as { items?: TaskResponsibility[] } | undefined)?.items ?? []);
          recordItems(items);
          verifiedConversations.add(conversationId);
        } catch {
          // Skip only this conversation when unavailable; never delete unverified schedules.
        }
      }
      if (verifiedConversations.size === 0) return { promoted: 0, deleted: 0 };
    }

    const isConversationVerified = (conversationId: string) =>
      globalVerified || verifiedConversations.has(conversationId);

    let promoted = 0;
    let deleted = 0;
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();

    for (const op of pendingOps) {
      if (this.inFlightRequestKeys.has(`${agentId}:${op.requestKey}`)) continue;
      if (!op.entries.every(entry => isConversationVerified(entry.conversationId))) continue;
      let anyCommitted = false;
      for (const entry of op.entries) {
        const active = activeByScheduleId.get(entry.scheduleId);
        if (active) {
          this.options.store.saveManagedSchedule({
            scheduleId: entry.scheduleId,
            agentId,
            sessionId: entry.sessionId,
            conversationId: active.conversation.id || entry.conversationId,
            graphId: active.graph_id,
            nodeId: active.node_id,
            createdAt: op.createdAt,
            updatedAt: nowIso,
          });
          promoted += 1;
          anyCommitted = true;
        }
      }
      if (anyCommitted) {
        this.options.store.saveManagedScheduleOp({ ...op, state: 'committed', updatedAt: nowIso });
        continue;
      }
      const ageMs = nowMs - Date.parse(op.updatedAt);
      if (Number.isFinite(ageMs) && ageMs >= PREPARED_OP_RECOVERY_GRACE_MS) {
        for (const entry of op.entries) {
          if (entry.opKind === 'create') {
            await this.tryDeleteSchedule(agentId, entry.sessionId, entry.scheduleId);
          }
        }
        this.options.store.saveManagedScheduleOp({ ...op, state: 'rolled_back', updatedAt: nowIso });
      }
    }

    const currentRows = this.options.store.listManagedSchedules(agentId);
    for (const row of currentRows) {
      if (!this.options.store.lifecycle.allowed(agentId)) break;
      if (!isConversationVerified(row.conversationId)) continue;
      if (this.inFlightNodes.has(`${agentId}:${row.graphId}:${row.nodeId}`)) continue;
      const active = activeByTaskKey.get(`${row.graphId}:${row.nodeId}`);
      if (active && active.wait?.schedule_id === row.scheduleId) continue;
      const removed = await this.tryDeleteSchedule(agentId, row.sessionId, row.scheduleId);
      if (removed) {
        this.options.store.deleteManagedSchedule(agentId, row.scheduleId);
        deleted += 1;
      }
    }
    return { promoted, deleted };
  }

  /** Reconcile managed schedules across all enabled Agents on startup or reconnect. */
  async reconcileAll(agentIds?: readonly string[]): Promise<void> {
    const targets = agentIds ?? this.options.agents.map(a => a.agentId);
    for (const agentId of targets) {
      try {
        await this.reconcileAgent(agentId);
      } catch (error) {
        this.options.onError?.(error);
      }
    }
  }

  private locateWaitSlot(args: Obj, nodeKey: string): Obj | undefined {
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

  private stripNullSchedules(args: Obj): void {
    const stripWait = (wait: Obj | undefined) => {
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

  private releaseInFlight(plan: PreparedTaskSchedulePlan): void {
    if (plan.requestKey) this.inFlightRequestKeys.delete(`${plan.agentId}:${plan.requestKey}`);
    for (const spec of plan.specs) {
      if (plan.graphId && spec.nodeId) {
        this.inFlightNodes.delete(`${plan.agentId}:${plan.graphId}:${spec.nodeId}`);
      }
    }
    for (const del of plan.postCommitDeletes) {
      this.inFlightNodes.delete(`${plan.agentId}:${del.graphId}:${del.nodeId}`);
    }
  }

  private async rollbackEntries(agentId: string, entries: readonly TaskManagedScheduleOpEntry[]): Promise<void> {
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i]!;
      if (entry.opKind === 'create') {
        await this.tryDeleteSchedule(agentId, entry.sessionId, entry.scheduleId);
      } else if (entry.opKind === 'update' && entry.previousSnapshot) {
        await this.tryRestoreSchedule(agentId, entry.sessionId, entry.scheduleId, entry.previousSnapshot);
      }
    }
  }

  private async tryDeleteSchedule(agentId: string, sessionId: string, scheduleId: string): Promise<boolean> {
    try {
      const res = await this.options.runtime.request('schedule.command', {
        agentId,
        sessionId,
        action: 'delete',
        args: { id: scheduleId },
      }) as { deleted?: boolean; code?: string };
      return res?.deleted === true || res?.code === 'schedule_not_found';
    } catch (error) {
      this.options.onError?.(error);
      return false;
    }
  }

  private async tryRestoreSchedule(
    agentId: string,
    sessionId: string,
    scheduleId: string,
    snapshot: NonNullable<TaskManagedScheduleOpEntry['previousSnapshot']>,
  ): Promise<void> {
    try {
      const res = await this.options.runtime.request('schedule.command', {
        agentId,
        sessionId,
        action: 'edit',
        args: {
          id: scheduleId,
          action: 'update',
          title: snapshot.title,
          prompt: snapshot.prompt,
          rrule: snapshot.rrule,
          active: snapshot.active,
        },
      }) as { code?: string; message?: string };
      if (res && typeof res.code === 'string') {
        // Swallow rollback failures (e.g. `not_future` if an original one-shot expired mid-flight)
        // so callers always receive the original IM rejection error.
        this.options.onError?.(new Error(`Rollback edit for ${scheduleId} returned ${res.code}: ${res.message ?? ''}`));
      }
    } catch (error) {
      this.options.onError?.(error);
    }
  }
}
