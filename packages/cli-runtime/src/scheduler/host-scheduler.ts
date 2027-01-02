import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TaskWaitInspection } from '@nano/product-contracts';
import type { ScheduleInput, ScheduleOutput } from '@nano/product-contracts/runtime-rpc';
import type { HostScheduleBridge } from '../mcp/host-gateway.js';

export type ScheduleStatus = 'active' | 'paused' | 'ended';
import {
  HostScheduleInputError,
  formatScheduleLocalTime,
  isFourDigitYearInstant,
  isRecurringKind,
  nextOccurrenceForRecord,
  nextRRuleOccurrence,
  normalizeScheduleTitle,
  parseRRule,
  resolveDueOccurrence,
  type HostScheduleRecord,
} from './recurrence.js';

const RETENTION_DAYS = 30;
const RETENTION_RECORDS = 200;
const DAY_MS = 86_400_000;
const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 100;

export interface ScheduleDeliveryReceipt {
  scheduledAt: string;
  deliveredAt: string;
  messageId: string;
  targetSessionId: string;
  prompt?: string;
}

export interface HostScheduleDeliveryHistory {
  records: ScheduleDeliveryReceipt[];
  earlierRecordsUnavailable: boolean;
  earlierRecordsPruned: boolean;
}

export interface HostScheduleTaskRow {
  id: string;
  agentId: string;
  sessionId: string;
  record: HostScheduleRecord;
  status: ScheduleStatus;
  createdAt: string;
  updatedAt: string;
  /** A timed delivery has started but admission has not been confirmed. */
  attemptedAt?: string;
  /** Written before submit. The target may differ from the current schedule binding. */
  unconfirmed?: { messageId: string; sessionId: string };
  lastDelivery?: ScheduleDeliveryReceipt;
  deliveryHistory: HostScheduleDeliveryHistory;
}

export interface ScheduleTriggerPayload {
  agentId: string;
  sessionId: string;
  scheduleId: string;
  title: string;
  prompt: string;
  scheduledAt: string;
  scheduledAtLocal: string;
  messageId: string;
  trigger: 'timed' | 'manual';
}

export interface ScheduleAttempt {
  previousSessionId?: string;
  /** True when a later recurrence is already due while a cross-session attempt remains unverified. */
  supersededByRecurrence?: boolean;
  /** Fence a timed submission against concurrent edits, deletion and session changes. */
  begin(sessionId: string): boolean;
  refused(): void;
  /** Advance past an unverified cross-session occurrence so later recurrences are not permanently wedged. */
  abandonUnconfirmed?(): boolean;
}

export interface HostSchedulerOptions {
  /** Resolve `<agentHome>` for a given `agentId`. */
  resolveAgentHome: (agentId: string) => string;
  /** List all agent IDs currently registered on this node. */
  listAgentIds: () => readonly string[];
  /** Deliver a due schedule occurrence dynamically to the agent's current active partition & session. */
  deliver: (payload: ScheduleTriggerPayload, attempt?: ScheduleAttempt) => Promise<{ accepted: boolean; targetSessionId?: string }>;
  /** Optional check: skip wall-clock delivery while an agent is paused/degraded/disabled. */
  isAgentPaused?: (agentId: string) => boolean;
  /** Optional check: list legacy DSH partition homes (`<nodeDshHome>` + `<nodeDshHome>/pa/*`) for automatic one-time import. */
  legacyDshHomes?: () => readonly string[];
  /** Optional error sink. */
  onError?: (error: unknown) => void;
}

function toScheduleRecord(record: HostScheduleRecord): ScheduleOutput<'catalog'>[number] extends infer _ ? HostScheduleRecord : never {
  switch (record.kind) {
    case 'after': return { id: record.id, kind: 'after', title: record.title, prompt: record.prompt, afterSeconds: record.afterSeconds, scheduledAt: record.scheduledAt };
    case 'at': return { id: record.id, kind: 'at', title: record.title, prompt: record.prompt, scheduledAt: record.scheduledAt };
    case 'every': return { id: record.id, kind: 'every', title: record.title, prompt: record.prompt, everySeconds: record.everySeconds, scheduledAt: record.scheduledAt };
    case 'daily': return { id: record.id, kind: 'daily', title: record.title, prompt: record.prompt, time: record.time, timeZone: record.timeZone, scheduledAt: record.scheduledAt };
    case 'weekly': return { id: record.id, kind: 'weekly', title: record.title, prompt: record.prompt, time: record.time, timeZone: record.timeZone, weekdays: [...record.weekdays], scheduledAt: record.scheduledAt };
    case 'cron': return { id: record.id, kind: 'cron', title: record.title, prompt: record.prompt, expression: record.expression, timeZone: record.timeZone, scheduledAt: record.scheduledAt };
    case 'rrule': return { id: record.id, kind: 'rrule', title: record.title, prompt: record.prompt, rrule: record.rrule, scheduledAt: record.scheduledAt };
  }
}

function toScheduleSpec(record: HostScheduleRecord): ScheduleOutput<'jobs'>[number]['schedule'] {
  switch (record.kind) {
    case 'after': return { kind: 'after', afterSeconds: record.afterSeconds, scheduledAt: record.scheduledAt };
    case 'at': return { kind: 'at', scheduledAt: record.scheduledAt };
    case 'every': return { kind: 'every', everySeconds: record.everySeconds, scheduledAt: record.scheduledAt };
    case 'daily': return { kind: 'daily', time: record.time, timeZone: record.timeZone, scheduledAt: record.scheduledAt };
    case 'weekly': return { kind: 'weekly', time: record.time, timeZone: record.timeZone, weekdays: [...record.weekdays], scheduledAt: record.scheduledAt };
    case 'cron': return { kind: 'cron', expression: record.expression, timeZone: record.timeZone, scheduledAt: record.scheduledAt };
    case 'rrule': return { kind: 'rrule', rrule: record.rrule, scheduledAt: record.scheduledAt };
  }
}

function toModelTask(row: HostScheduleTaskRow): ScheduleOutput<'create'> {
  return {
    ...toScheduleRecord(row.record),
    scheduledAtLocal: formatScheduleLocalTime(row.record, row.record.scheduledAt),
    status: row.status,
    updatedAt: row.updatedAt,
    ...(row.lastDelivery
      ? {
          lastDelivery: {
            scheduledAt: row.lastDelivery.scheduledAt,
            deliveredAt: row.lastDelivery.deliveredAt,
            targetSessionId: row.lastDelivery.targetSessionId,
          },
        }
      : {}),
  };
}

function nextUpdatedAt(previous: string, nowMs: number): string {
  const prevMs = Date.parse(previous);
  return new Date(Math.max(nowMs, Number.isFinite(prevMs) ? prevMs + 1 : nowMs)).toISOString();
}

function compareTasksForList(left: HostScheduleTaskRow, right: HostScheduleTaskRow): number {
  const leftActive = left.status === 'active' ? 0 : 1;
  const rightActive = right.status === 'active' ? 0 : 1;
  if (leftActive !== rightActive) return leftActive - rightActive;
  return left.record.scheduledAt.localeCompare(right.record.scheduledAt) || left.id.localeCompare(right.id);
}

/**
 * Node-authoritative, zero-DSH persistent scheduler (`<agentHome>/host-schedules.sqlite3`).
 *
 * Serves external CLI main agents directly without launching DSH, supports all 7 Nano
 * schedule kinds with IANA TZID/DST and logical clock control, and idempotently imports
 * legacy DSH schedule tasks from `<partitionHome>/schedules/<sha256(agentId)>` without
 * modifying or deleting original DSH files.
 */
export class HostScheduler {
  private readonly dbs = new Map<string, DatabaseSync>();
  private readonly importedAgents = new Set<string>();
  private readonly delivering = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private hostClock = false;
  private now: () => number = () => Date.now();

  constructor(private readonly options: HostSchedulerOptions) {}

  /** Switch to a monotonic logical clock for isolated E2E tests; disables wall-clock timers. */
  useClock(now: () => number): void {
    this.now = now;
    this.hostClock = true;
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  get isLogicalClock(): boolean {
    return this.hostClock;
  }

  /** Start adaptive wall-clock polling (no-op in logical clock mode). */
  start(pollIntervalMs = 2_000): void {
    if (this.running || this.hostClock) return;
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      this.timer = setTimeout(() => {
        void this.tickDue(this.now())
          .catch(err => this.options.onError?.(err))
          .finally(loop);
      }, pollIntervalMs);
      this.timer.unref();
    };
    loop();
  }

  /** Stop background polling and close all open per-agent SQLite databases. */
  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    for (const db of this.dbs.values()) {
      try {
        db.close();
      } catch {
        // Ignore close errors during shutdown.
      }
    }
    this.dbs.clear();
  }

  /** Advance logical clock to `nowMs` and synchronously deliver all due tasks for active agents. */
  async advanceTo(nowMs: number, agentIds?: readonly string[]): Promise<number> {
    return this.tickDue(nowMs, agentIds);
  }

  /** Close and delete the scheduler database for a permanently deleted agent. */
  purgeAgent(agentId: string): void {
    const existing = this.dbs.get(agentId);
    if (existing) {
      try {
        existing.close();
      } catch {
        // Ignore.
      }
      this.dbs.delete(agentId);
    }
    this.importedAgents.delete(agentId);
    try {
      const dbPath = this.dbPathFor(agentId);
      for (const suffix of ['', '-wal', '-shm']) {
        rmSync(`${dbPath}${suffix}`, { force: true });
      }
    } catch {
      // Ignore if agentHome already removed.
    }
  }

  /**
   * Rebind schedules after an engine switch.
   *
   * Args:
   *   agentId: Owner of the schedules.
   *   newSessionId: Destination session in the new engine.
   *   oldSessionId: Restrict the move to this source session. Omit for Global's shared root.
   */
  rebindAgentSessions(agentId: string, newSessionId: string, oldSessionId?: string): void {
    const source = oldSessionId === undefined ? [] : [oldSessionId];
    this.dbFor(agentId).prepare(`
      UPDATE schedules SET session_id = ?, payload_json = json_set(payload_json, '$.sessionId', ?)
      WHERE agent_id = ? ${source.length ? 'AND session_id = ?' : ''}
    `).run(newSessionId, newSessionId, agentId, ...source);
  }

  /** True if the agent currently has any active scheduled tasks. */
  hasActiveSchedules(agentId: string): boolean {
    const db = this.dbFor(agentId);
    const row = db.prepare(`SELECT 1 FROM schedules WHERE agent_id = ? AND status = 'active' LIMIT 1`).get(agentId);
    return Boolean(row);
  }

  /** Return a `HostScheduleBridge` adapter suitable for `CliMainRuntime` & `HostMcpGateway`. */
  /** Expose a `HostScheduleBridge` usable directly by `HostMcpGateway` for CLI main agents. */
  asBridge(): HostScheduleBridge {
    return {
      list: (agentId, sessionId, args) => {
        const raw = args as Record<string, unknown>;
        let active = typeof raw.active === 'boolean' ? raw.active : undefined;
        if (active === undefined && typeof raw.status === 'string') {
          const st = raw.status.trim().toLowerCase();
          if (st === 'active') active = true;
          else if (st === 'paused' || st === 'ended' || st === 'inactive') active = false;
        }
        return this.list(agentId, sessionId, {
          ...(active !== undefined ? { active } : {}),
          ...(typeof raw.limit === 'number' ? { limit: raw.limit } : {}),
          ...(typeof raw.offset === 'number' ? { offset: raw.offset } : {}),
        });
      },
      create: (agentId, sessionId, args) => {
        const raw = args as Record<string, unknown>;
        const title = raw.title ?? raw.name;
        const rrule = typeof raw.rrule === 'string' && raw.rrule.trim()
          ? raw.rrule
          : synthesizeRRuleFromSpec(raw.spec, typeof raw.timezone === 'string' ? raw.timezone : undefined, this.now());
        return this.create(agentId, sessionId, { title, prompt: raw.prompt, rrule });
      },
      view: (agentId, sessionId, args) =>
        this.view(agentId, sessionId, String((args as { id?: unknown }).id ?? '')),
      edit: (agentId, sessionId, args) => {
        const raw = args as Record<string, unknown>;
        const id = String(raw.id ?? '');
        const rawAction = String(raw.action ?? 'update').trim().toLowerCase();
        if (rawAction === 'trigger') {
          return this.triggerNow(agentId, sessionId, id);
        }
        if (rawAction === 'pause') {
          return this.edit(agentId, sessionId, {
            id,
            action: 'update',
            active: false,
            ...(typeof raw.expectedUpdatedAt === 'string' ? { expectedUpdatedAt: raw.expectedUpdatedAt } : {}),
          });
        }
        if (rawAction === 'resume') {
          return this.edit(agentId, sessionId, {
            id,
            action: 'update',
            active: true,
            ...(typeof raw.expectedUpdatedAt === 'string' ? { expectedUpdatedAt: raw.expectedUpdatedAt } : {}),
          });
        }
        const normalizedAction = rawAction === 'delete' ? 'delete' : 'update';
        const rrule = typeof raw.rrule === 'string'
          ? raw.rrule
          : (raw.spec ? synthesizeRRuleFromSpec(raw.spec, typeof raw.timezone === 'string' ? raw.timezone : undefined, this.now()) : undefined);
        return this.edit(agentId, sessionId, {
          id,
          action: normalizedAction,
          ...(raw.title !== undefined || raw.name !== undefined ? { title: String(raw.title ?? raw.name) } : {}),
          ...(raw.prompt !== undefined ? { prompt: String(raw.prompt) } : {}),
          ...(rrule !== undefined ? { rrule } : {}),
          ...(typeof raw.active === 'boolean' ? { active: raw.active } : {}),
          ...(typeof raw.expectedUpdatedAt === 'string' ? { expectedUpdatedAt: raw.expectedUpdatedAt } : {}),
        });
      },
    };
  }

  /** Manually trigger one schedule delivery immediately (used by `schedule_edit(action="trigger")`). */
  async triggerNow(agentId: string, sessionId: string, id: string): Promise<Record<string, unknown>> {
    const row = this.loadRow(agentId, id);
    if (!row || (sessionId && row.sessionId !== sessionId)) {
      return { id, code: 'schedule_not_found' };
    }
    const { accepted, current } = await this.deliver(row, this.now());
    return { ...(current ? toModelTask(current) : { id }), triggered: accepted };
  }

  /** Unified dispatcher matching `schedule.command` RPC actions. */
  async command(params: {
    agentId: string;
    sessionId?: string;
    action: string;
    args?: Record<string, unknown>;
  }): Promise<unknown> {
    const { agentId, sessionId = '', action, args = {} } = params;
    switch (action) {
      case 'jobs':
        return this.jobs(agentId, sessionId || undefined);
      case 'catalog':
        return this.catalog(agentId, sessionId || undefined);
      case 'list':
        return this.list(agentId, sessionId, args as ScheduleInput<'list'>['args']);
      case 'view':
        return this.view(agentId, sessionId, String(args.id ?? ''));
      case 'create':
        return this.create(agentId, sessionId, args as { title: string; prompt: string; rrule: string });
      case 'edit':
        return this.edit(agentId, sessionId, args as ScheduleInput<'edit'>['args']);
      case 'delete':
        return this.delete(
          agentId,
          sessionId,
          String(args.id ?? ''),
          args.expectedUpdatedAt as string | null | undefined,
        );
      case 'history':
        return this.history(agentId, sessionId, String(args.id ?? ''), typeof args.limit === 'number' ? args.limit : undefined);
      default:
        throw new HostScheduleInputError('invalid_selector', `Unsupported schedule action: ${action}`);
    }
  }

  /** Create a new RRULE schedule anchored to the current clock. */
  async create(
    agentId: string,
    sessionId: string,
    args: { title?: unknown; prompt?: unknown; rrule?: unknown },
  ): Promise<ScheduleOutput<'create'>> {
    const nowMs = this.now();
    const title = normalizeScheduleTitle(args.title);
    if (typeof args.prompt !== 'string' || args.prompt.trim().length === 0) {
      throw new HostScheduleInputError('invalid_prompt', 'prompt must be non-empty after trimming.');
    }
    const prompt = args.prompt.trim();
    if (typeof args.rrule !== 'string') {
      throw new HostScheduleInputError('invalid_rule', 'rrule must be a string.');
    }
    const parsed = parseRRule(args.rrule);
    if (!isFourDigitYearInstant(nowMs)) {
      throw new HostScheduleInputError('time_out_of_range', 'Reference time is outside supported range.');
    }
    const nextMs = nextRRuleOccurrence(parsed, nowMs);
    if (nextMs === undefined) {
      throw new HostScheduleInputError('not_future', 'rrule must contain an occurrence strictly in the future.');
    }

    const id = `schedule-${randomUUID()}`;
    const nowIso = new Date(nowMs).toISOString();
    const record: HostScheduleRecord = {
      id,
      kind: 'rrule',
      title,
      prompt,
      rrule: parsed.expression,
      scheduledAt: new Date(nextMs).toISOString(),
    };
    const row: HostScheduleTaskRow = {
      id,
      agentId,
      sessionId,
      record,
      status: 'active',
      createdAt: nowIso,
      updatedAt: nowIso,
      deliveryHistory: { records: [], earlierRecordsUnavailable: false, earlierRecordsPruned: false },
    };
    this.insertRow(this.dbFor(agentId), row);
    return toModelTask(row);
  }

  /** List schedules bound to `agentId` (and optional `sessionId` scope). */
  async list(
    agentId: string,
    sessionId: string,
    args?: { active?: boolean; limit?: number; offset?: number },
  ): Promise<ScheduleOutput<'list'>> {
    const limit = args?.limit ?? DEFAULT_LIST_LIMIT;
    const offset = args?.offset ?? 0;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT || !Number.isSafeInteger(offset) || offset < 0) {
      throw new HostScheduleInputError('invalid_rule', `limit must be 1-${MAX_LIST_LIMIT} and offset must be >= 0.`);
    }
    const all = this.loadRows(agentId).filter(
      row => (!sessionId || row.sessionId === sessionId) &&
        (args?.active === undefined || (args.active ? row.status === 'active' : row.status !== 'active')),
    );
    all.sort(compareTasksForList);
    const slice = all.slice(offset, offset + limit).map(toModelTask);
    return { items: slice, shown: slice.length, total: all.length, limit, offset };
  }

  /** View one schedule task by id. */
  async view(agentId: string, sessionId: string, id: string): Promise<ScheduleOutput<'view'>> {
    const row = this.loadRow(agentId, id);
    if (!row || (sessionId && row.sessionId !== sessionId)) {
      return { id, code: 'schedule_not_found' };
    }
    return toModelTask(row);
  }

  /** Update, pause, resume, or delete a schedule with optimistic concurrency (`expectedUpdatedAt`). */
  async edit(
    agentId: string,
    sessionId: string,
    args: ScheduleInput<'edit'>['args'],
  ): Promise<ScheduleOutput<'edit'>> {
    if (args.action === 'delete') {
      if (args.title !== undefined || args.prompt !== undefined || args.rrule !== undefined || args.active !== undefined) {
        return { code: 'invalid_selector', message: 'delete accepts only id, action, and expectedUpdatedAt.' };
      }
      const res = await this.delete(agentId, sessionId, args.id, args.expectedUpdatedAt);
      return res.deleted ? { id: args.id, deleted: true } : { id: args.id, code: res.code };
    }
    if (args.title === undefined && args.prompt === undefined && args.rrule === undefined && args.active === undefined) {
      return { code: 'invalid_selector', message: 'update requires at least one of title, prompt, rrule, or active.' };
    }
    const current = this.loadRow(agentId, args.id);
    if (!current || (sessionId && current.sessionId !== sessionId)) {
      return { id: args.id, code: 'schedule_not_found' };
    }
    if (args.expectedUpdatedAt !== undefined && args.expectedUpdatedAt !== current.updatedAt) {
      return { id: args.id, code: 'schedule_conflict' };
    }

    const nowMs = this.now();
    try {
      const nextTitle = args.title === undefined ? current.record.title : normalizeScheduleTitle(args.title);
      const rawPrompt = args.prompt === undefined ? current.record.prompt : args.prompt;
      if (typeof rawPrompt !== 'string' || rawPrompt.trim().length === 0) {
        return { code: 'invalid_prompt', message: 'prompt must be non-empty after trimming.' };
      }
      const nextPrompt = rawPrompt.trim();
      const resuming = args.active === true;

      let nextRecord: HostScheduleRecord;
      let changedRule = false;
      if (args.rrule !== undefined) {
        const parsed = parseRRule(args.rrule);
        const same = current.record.kind === 'rrule' && current.record.rrule === parsed.expression;
        if (same && !resuming) {
          nextRecord = { ...current.record, title: nextTitle, prompt: nextPrompt };
        } else {
          const nextMs = nextRRuleOccurrence(parsed, nowMs);
          if (nextMs === undefined) {
            return { code: 'not_future', message: 'rrule must contain an occurrence strictly in the future.' };
          }
          nextRecord = {
            id: current.id,
            kind: 'rrule',
            title: nextTitle,
            prompt: nextPrompt,
            rrule: parsed.expression,
            scheduledAt: new Date(nextMs).toISOString(),
          };
          changedRule = !same || nextRecord.scheduledAt !== current.record.scheduledAt;
        }
      } else if (resuming) {
        if (isRecurringKind(current.record)) {
          const nextIso = Date.parse(current.record.scheduledAt) > nowMs
            ? current.record.scheduledAt
            : nextOccurrenceForRecord(current.record, nowMs);
          if (!nextIso) {
            return { code: 'not_future', message: 'The scheduled time must be strictly in the future.' };
          }
          nextRecord = { ...current.record, title: nextTitle, prompt: nextPrompt, scheduledAt: nextIso };
          changedRule = nextIso !== current.record.scheduledAt;
        } else {
          if (Date.parse(current.record.scheduledAt) <= nowMs) {
            return { code: 'not_future', message: 'The scheduled time must be strictly in the future.' };
          }
          nextRecord = { ...current.record, title: nextTitle, prompt: nextPrompt };
        }
      } else {
        nextRecord = { ...current.record, title: nextTitle, prompt: nextPrompt };
      }

      let nextStatus: ScheduleStatus = current.status;
      if (args.active === false) nextStatus = 'paused';
      else if (args.active === true || (changedRule && current.status === 'ended')) nextStatus = 'active';

      const updated: HostScheduleTaskRow = {
        ...current,
        record: nextRecord,
        status: nextStatus,
        updatedAt: nextUpdatedAt(current.updatedAt, nowMs),
      };
      if (changedRule || nextStatus !== 'active') {
        delete updated.attemptedAt;
        delete updated.unconfirmed;
      }
      this.updateRow(updated);
      return toModelTask(updated);
    } catch (error) {
      if (error instanceof HostScheduleInputError) return { code: error.code, message: error.message };
      return { code: 'internal_error', message: 'The schedule operation failed.' };
    }
  }

  /** Delete one schedule task by id. */
  async delete(
    agentId: string,
    sessionId: string,
    id: string,
    expectedUpdatedAt?: string | null,
  ): Promise<ScheduleOutput<'delete'>> {
    const current = this.loadRow(agentId, id);
    if (!current || (sessionId && current.sessionId !== sessionId)) {
      return { id, deleted: false, code: 'schedule_not_found' };
    }
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== current.updatedAt) {
      return { id, deleted: false, code: 'schedule_conflict' };
    }
    const db = this.dbFor(agentId);
    db.prepare('DELETE FROM schedules WHERE id = ? AND agent_id = ?').run(id, agentId);
    return { id, deleted: true };
  }

  /** Return all jobs for an agent in `schedule.command(action="jobs")` wire shape. */
  jobs(agentId: string, sessionId?: string): ScheduleOutput<'jobs'> {
    return this.loadRows(agentId)
      .filter(row => !sessionId || row.sessionId === sessionId)
      .sort(compareTasksForList)
      .map(row => ({
        id: row.id,
        sessionId: row.sessionId,
        name: row.record.title,
        instruction: row.record.prompt,
        schedule: toScheduleSpec(row.record),
        status: row.status,
        enabled: row.status === 'active',
        delete_after_run: !isRecurringKind(row.record),
      }));
  }

  /** Return all schedules in `schedule.command(action="catalog")` wire shape. */
  catalog(agentId: string, sessionId?: string): ScheduleOutput<'catalog'> {
    return this.loadRows(agentId)
      .filter(row => !sessionId || row.sessionId === sessionId)
      .sort(compareTasksForList)
      .map(row => ({
        ...toScheduleRecord(row.record),
        sessionId: row.sessionId,
        status: row.status,
        ...(row.lastDelivery
          ? {
              lastDelivery: {
                scheduledAt: row.lastDelivery.scheduledAt,
                deliveredAt: row.lastDelivery.deliveredAt,
                messageId: row.lastDelivery.messageId,
                ...(row.lastDelivery.prompt ? { prompt: row.lastDelivery.prompt } : {}),
              },
            }
          : {}),
      }));
  }

  /** Return bounded 30-day / 200-entry delivery history for one schedule task. */
  history(agentId: string, sessionId: string, id: string, limit = 50): ScheduleOutput<'history'> {
    const row = this.loadRow(agentId, id);
    if (!row || (sessionId && row.sessionId !== sessionId)) {
      return { id, code: 'schedule_not_found' };
    }
    const records = row.deliveryHistory.records.slice(-Math.min(Math.max(1, limit), RETENTION_RECORDS)).map(r => ({
      scheduledAt: r.scheduledAt,
      deliveredAt: r.deliveredAt,
      messageId: r.messageId,
      ...(r.prompt !== undefined ? { prompt: r.prompt } : {}),
    }));
    return {
      id,
      records,
      earlierRecordsUnavailable: row.deliveryHistory.earlierRecordsUnavailable,
      earlierRecordsPruned: row.deliveryHistory.earlierRecordsPruned,
      retention: { days: RETENTION_DAYS, records: RETENTION_RECORDS },
    };
  }

  /** Inspect whether a schedule is still active and valid for `schedule.wait.inspect`. */
  waitInspect(agentId: string, sessionId: string, scheduleId: string): TaskWaitInspection {
    const nowMs = this.now();
    const checked_at = new Date(nowMs).toISOString();
    const row = this.loadRow(agentId, scheduleId);
    if (!row) {
      return { valid: false, checked_at, reason_code: 'missing', owner_agent_id: agentId, session_id: sessionId };
    }
    if (sessionId && row.sessionId !== sessionId) {
      return { valid: false, checked_at, reason_code: 'owner_or_session_mismatch' };
    }
    if (row.status !== 'active') {
      return {
        valid: false,
        checked_at,
        reason_code: 'inactive',
        owner_agent_id: agentId,
        session_id: row.sessionId,
        next_check_at: row.record.scheduledAt,
      };
    }
    if (!(Date.parse(row.record.scheduledAt) > nowMs)) {
      return {
        valid: false,
        checked_at,
        reason_code: 'expired',
        owner_agent_id: agentId,
        session_id: row.sessionId,
        next_check_at: row.record.scheduledAt,
      };
    }
    return {
      valid: true,
      checked_at,
      owner_agent_id: agentId,
      session_id: row.sessionId,
      next_check_at: row.record.scheduledAt,
    };
  }

  /** Return recent schedule delivery evidence records for `schedule.evidence`. */
  evidence(agentId: string, sessionId: string): Array<{
    accepted: true;
    pending: false;
    messageId: string;
    scheduleId: string;
    scheduledAt?: string;
    trigger: 'timed' | 'manual';
  }> {
    const out: Array<{
      accepted: true;
      pending: false;
      messageId: string;
      scheduleId: string;
      scheduledAt?: string;
      trigger: 'timed' | 'manual';
    }> = [];
    for (const row of this.loadRows(agentId)) {
      if (sessionId && row.sessionId !== sessionId) continue;
      for (const rec of row.deliveryHistory.records) {
        out.push({
          accepted: true,
          pending: false,
          messageId: rec.messageId,
          scheduleId: row.id,
          scheduledAt: rec.scheduledAt,
          trigger: rec.messageId.startsWith('sched_manual_') ? 'manual' : 'timed',
        });
      }
    }
    return out;
  }

  /**
   * Idempotently import legacy DSH schedules for `agentId` from
   * `<partitionHome>/schedules/<sha256(agentId)>` (scanning both ordinary and PA homes).
   * Original DSH files are NEVER modified or deleted.
   */
  importLegacyDshSchedules(agentId: string, extraHomes: readonly string[] = []): number {
    if (this.importedAgents.has(agentId) && extraHomes.length === 0) return 0;
    const db = this.dbFor(agentId, true);
    if (extraHomes.length === 0) {
      const marker = db.prepare(`SELECT value FROM metadata WHERE key = 'migrated_from_dsh'`).get() as { value: string } | undefined;
      if (marker?.value === '1') {
        this.importedAgents.add(agentId);
        return 0;
      }
    }

    const digest = createHash('sha256').update(agentId).digest('hex');
    const homes = new Set<string>([...(this.options.legacyDshHomes?.() ?? []), ...extraHomes]);
    const scheduleRoots: string[] = [];
    for (const root of homes) {
      if (!root || !existsSync(root)) continue;
      const direct = join(root, 'schedules', digest);
      if (existsSync(direct)) scheduleRoots.push(direct);
      const paRoot = join(root, 'pa');
      if (existsSync(paRoot)) {
        try {
          for (const entry of readdirSync(paRoot, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const paDir = join(paRoot, entry.name, 'schedules', digest);
            if (existsSync(paDir)) scheduleRoots.push(paDir);
          }
        } catch {
          // Ignore unreadable directories.
        }
      }
    }

    let imported = 0;
    for (const dir of scheduleRoots) {
      const jsonFiles = collectJsonFiles(dir);
      for (const file of jsonFiles) {
        try {
          const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
          for (const candidate of extractLegacyTasks(raw)) {
            if (this.loadRowRaw(db, candidate.id)) continue;
            this.insertRow(db, {
              ...candidate,
              agentId,
            });
            imported++;
          }
        } catch {
          // Ignore unreadable or non-task JSON files.
        }
      }
    }

    if (extraHomes.length === 0) {
      db.prepare(`INSERT INTO metadata(key, value) VALUES('migrated_from_dsh', '1') ON CONFLICT(key) DO UPDATE SET value='1'`).run();
      this.importedAgents.add(agentId);
    }
    return imported;
  }

  /** Evaluate due schedules across agents at `nowMs`, coalescing missed occurrences. */
  async tickDue(nowMs: number, agentIds?: readonly string[]): Promise<number> {
    const targets = agentIds ?? this.options.listAgentIds();
    let delivered = 0;
    for (const agentId of targets) {
      if (this.options.isAgentPaused?.(agentId)) continue;
      const db = this.dbFor(agentId);
      const candidates = db.prepare("SELECT id, scheduled_at FROM schedules WHERE agent_id = ? AND status = 'active'")
        .all(agentId) as Array<{ id: string; scheduled_at: string }>;
      for (const { id, scheduled_at } of candidates) {
        if (Date.parse(scheduled_at) > nowMs) continue;
        // A previous delivery may have yielded to a pause, edit, deletion or another tick.
        if (this.dbs.get(agentId) !== db || this.options.isAgentPaused?.(agentId)) break;
        const key = `${agentId}:${id}`;
        if (this.delivering.has(key)) continue;
        const row = this.loadRowRaw(db, id);
        if (!row || row.status !== 'active') continue;
        // Coalesce only occurrences we have never submitted. Keep the first
        // attempt's identity even if a retry crosses a recurrence or restart.
        const due = resolveDueOccurrence(row.record, row.attemptedAt ? Date.parse(row.attemptedAt) : nowMs);
        if (!due) continue;
        if (!row.attemptedAt) {
          row.attemptedAt = due.dueScheduledAt;
          this.updateRow(row);
        }
        this.delivering.add(key);
        try {
          const outcome = await this.deliver(row, nowMs, due);
          if (outcome.accepted) {
            delivered++;
          } else if (outcome.abandoned) {
            const refreshed = this.dbs.get(agentId) === db ? this.loadRowRaw(db, id) : undefined;
            if (refreshed && refreshed.status === 'active' && !this.options.isAgentPaused?.(agentId)) {
              const nextDue = resolveDueOccurrence(refreshed.record, nowMs);
              if (nextDue) {
                refreshed.attemptedAt = nextDue.dueScheduledAt;
                this.updateRow(refreshed);
                if ((await this.deliver(refreshed, nowMs, nextDue)).accepted) delivered++;
              }
            }
          }
        } catch (error) {
          this.options.onError?.(error);
        } finally {
          this.delivering.delete(key);
        }
      }
    }
    return delivered;
  }

  private async deliver(
    row: HostScheduleTaskRow,
    nowMs: number,
    due?: ReturnType<typeof resolveDueOccurrence>,
  ): Promise<{ accepted: boolean; abandoned?: boolean; current?: HostScheduleTaskRow }> {
    const { agentId, id, sessionId, record } = row;
    const deliveredAt = new Date(nowMs).toISOString();
    const scheduledAt = due?.dueScheduledAt ?? deliveredAt;
    const messageId = due ? `schedule:${id}:${Date.parse(scheduledAt)}` : `sched_manual_${randomUUID()}`;
    const previousSessionId = row.unconfirmed?.messageId === messageId ? row.unconfirmed.sessionId : undefined;
    const nextRecurrenceAt = due?.nextScheduledAt;
    const supersededByRecurrence = Boolean(
      previousSessionId && nextRecurrenceAt && Date.parse(nextRecurrenceAt) <= nowMs,
    );
    let abandoned = false;
    const attempt: ScheduleAttempt | undefined = due ? {
      previousSessionId,
      supersededByRecurrence,
      begin: target => {
        const db = this.dbs.get(agentId);
        const live = db && this.loadRowRaw(db, id);
        if (!live || live.status !== 'active' || live.attemptedAt !== scheduledAt || live.sessionId !== sessionId ||
            (previousSessionId && previousSessionId !== target)) return false;
        live.unconfirmed = { messageId, sessionId: target };
        this.updateRow(live);
        return true;
      },
      refused: () => {
        // A busy retry says nothing about admission of an earlier, unacknowledged submit.
        if (previousSessionId) return;
        const db = this.dbs.get(agentId);
        const live = db && this.loadRowRaw(db, id);
        if (live?.unconfirmed?.messageId !== messageId) return;
        delete live.unconfirmed;
        this.updateRow(live);
      },
      abandonUnconfirmed: () => {
        if (!supersededByRecurrence || !nextRecurrenceAt) return false;
        const db = this.dbs.get(agentId);
        const live = db && this.loadRowRaw(db, id);
        if (!live || live.status !== 'active' || live.attemptedAt !== scheduledAt ||
            live.unconfirmed?.messageId !== messageId || live.unconfirmed.sessionId !== previousSessionId) {
          return false;
        }
        live.record.scheduledAt = nextRecurrenceAt;
        delete live.attemptedAt;
        delete live.unconfirmed;
        live.updatedAt = nextUpdatedAt(live.updatedAt, nowMs);
        this.updateRow(live);
        abandoned = true;
        return true;
      },
    } : undefined;
    const result = await this.options.deliver({
      agentId, sessionId, scheduleId: id, title: record.title, prompt: record.prompt,
      scheduledAt, scheduledAtLocal: formatScheduleLocalTime(record, scheduledAt),
      messageId, trigger: due ? 'timed' : 'manual',
    }, attempt);

    // Merge into the live row synchronously. A deletion cannot retract accepted input.
    const db = this.dbs.get(agentId);
    const current = db && this.loadRowRaw(db, id);
    const accepted = result.accepted === true;
    if (!accepted || !current) return { accepted, abandoned, current };

    const receipt = {
      scheduledAt, deliveredAt, messageId, targetSessionId: result.targetSessionId ?? sessionId, prompt: record.prompt,
    };
    if (due) {
      if (current.unconfirmed?.messageId === messageId) delete current.unconfirmed;
      // Settling an earlier admission must not undo a later migration.
      if (!previousSessionId && current.sessionId === sessionId) current.sessionId = receipt.targetSessionId;
      // Edits can change the next occurrence even when the accepted occurrence is unchanged.
      const liveDue = current.updatedAt === row.updatedAt ? due :
        resolveDueOccurrence(current.record, current.attemptedAt ? Date.parse(current.attemptedAt) : nowMs);
      if (current.attemptedAt === scheduledAt) delete current.attemptedAt;
      if (current.status === 'active' && liveDue?.dueScheduledAt === scheduledAt) {
        if (liveDue.nextScheduledAt) current.record.scheduledAt = liveDue.nextScheduledAt;
        else current.status = 'ended';
      }
    }

    const history = current.deliveryHistory;
    const appended = [...history.records, receipt];
    const floor = nowMs - RETENTION_DAYS * DAY_MS;
    history.records = appended.filter(r => Date.parse(r.deliveredAt) >= floor).slice(-RETENTION_RECORDS);
    if (history.records.length !== appended.length) {
      history.earlierRecordsUnavailable = true;
      history.earlierRecordsPruned = true;
    }
    current.lastDelivery = receipt;
    current.updatedAt = nextUpdatedAt(current.updatedAt, nowMs);
    this.updateRow(current);
    return { accepted, current };
  }

  private dbPathFor(agentId: string): string {
    return join(this.options.resolveAgentHome(agentId), 'host-schedules.sqlite3');
  }

  private dbFor(agentId: string, skipImport = false): DatabaseSync {
    let db = this.dbs.get(agentId);
    if (!db) {
      const home = this.options.resolveAgentHome(agentId);
      mkdirSync(home, { recursive: true });
      db = new DatabaseSync(join(home, 'host-schedules.sqlite3'));
      db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS schedules (
          id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          status TEXT NOT NULL,
          scheduled_at TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_schedules_agent_status ON schedules(agent_id, status, scheduled_at);
        CREATE INDEX IF NOT EXISTS idx_schedules_agent_session ON schedules(agent_id, session_id);
        CREATE TABLE IF NOT EXISTS metadata (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
      this.dbs.set(agentId, db);
    }
    if (!skipImport && !this.importedAgents.has(agentId)) {
      this.importLegacyDshSchedules(agentId);
    }
    return db;
  }

  private loadRows(agentId: string): HostScheduleTaskRow[] {
    const db = this.dbFor(agentId);
    const rows = db.prepare('SELECT payload_json FROM schedules WHERE agent_id = ?').all(agentId) as Array<{ payload_json: string }>;
    return rows.map(r => JSON.parse(r.payload_json) as HostScheduleTaskRow);
  }

  private loadRow(agentId: string, id: string): HostScheduleTaskRow | undefined {
    const db = this.dbFor(agentId);
    return this.loadRowRaw(db, id);
  }

  private loadRowRaw(db: DatabaseSync, id: string): HostScheduleTaskRow | undefined {
    const row = db.prepare('SELECT payload_json FROM schedules WHERE id = ?').get(id) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as HostScheduleTaskRow) : undefined;
  }

  private updateRow(row: HostScheduleTaskRow): void {
    this.dbFor(row.agentId).prepare(`
      UPDATE schedules SET session_id = ?, status = ?, scheduled_at = ?, payload_json = ?, updated_at = ?
      WHERE id = ? AND agent_id = ?
    `).run(row.sessionId, row.status, row.record.scheduledAt, JSON.stringify(row), row.updatedAt, row.id, row.agentId);
  }

  private insertRow(db: DatabaseSync, row: HostScheduleTaskRow): void {
    db.prepare(`
      INSERT INTO schedules(id, agent_id, session_id, status, scheduled_at, payload_json, updated_at)
      VALUES(?, ?, ?, ?, ?, ?, ?)
    `).run(row.id, row.agentId, row.sessionId, row.status, row.record.scheduledAt, JSON.stringify(row), row.updatedAt);
  }
}

function collectJsonFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && entry.name.endsWith('.json')) out.push(full);
    }
  };
  visit(root);
  return out;
}

function normalizeLegacyRecord(raw: Record<string, unknown>): HostScheduleRecord | undefined {
  const id = typeof raw.id === 'string' ? raw.id : undefined;
  const kind = typeof raw.kind === 'string' ? raw.kind : undefined;
  const title = typeof raw.title === 'string' ? raw.title : 'Scheduled Task';
  const prompt = typeof raw.prompt === 'string' ? raw.prompt : undefined;
  const scheduledAt = typeof raw.scheduledAt === 'string' ? raw.scheduledAt : undefined;
  if (!id || !kind || !prompt || !scheduledAt) return undefined;
  switch (kind) {
    case 'after':
      return typeof raw.afterSeconds === 'number'
        ? { id, kind, title, prompt, afterSeconds: raw.afterSeconds, scheduledAt }
        : undefined;
    case 'at':
      return { id, kind, title, prompt, scheduledAt };
    case 'every':
      return typeof raw.everySeconds === 'number'
        ? { id, kind, title, prompt, everySeconds: raw.everySeconds, scheduledAt }
        : undefined;
    case 'daily':
      return typeof raw.time === 'string' && typeof raw.timeZone === 'string'
        ? { id, kind, title, prompt, time: raw.time, timeZone: raw.timeZone, scheduledAt }
        : undefined;
    case 'weekly':
      return typeof raw.time === 'string' && typeof raw.timeZone === 'string' && Array.isArray(raw.weekdays)
        ? { id, kind, title, prompt, time: raw.time, timeZone: raw.timeZone, weekdays: raw.weekdays.map(Number), scheduledAt }
        : undefined;
    case 'cron':
      return typeof raw.expression === 'string' && typeof raw.timeZone === 'string'
        ? { id, kind, title, prompt, expression: raw.expression, timeZone: raw.timeZone, scheduledAt }
        : undefined;
    case 'rrule':
      return typeof raw.rrule === 'string'
        ? { id, kind, title, prompt, rrule: raw.rrule, scheduledAt }
        : undefined;
    default:
      return undefined;
  }
}

function extractLegacyTasks(raw: unknown): HostScheduleTaskRow[] {
  const candidates: Array<Record<string, unknown>> = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    if (obj.record && typeof obj.record === 'object' && obj.status && obj.target) {
      candidates.push(obj);
      return;
    }
    if (obj.data && typeof obj.data === 'object') {
      visit(obj.data);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') visit(val);
    }
  };
  visit(raw);

  const out: HostScheduleTaskRow[] = [];
  for (const item of candidates) {
    const rec = normalizeLegacyRecord(item.record as Record<string, unknown>);
    if (!rec) continue;
    const status = item.status === 'active' || item.status === 'paused' || item.status === 'ended' ? item.status : 'active';
    const target = item.target as { kind?: string; sessionId?: string } | undefined;
    const sessionId = typeof target?.sessionId === 'string' ? target.sessionId : '';
    const nowIso = new Date().toISOString();
    const rawHistory = item.deliveryHistory as { records?: ScheduleDeliveryReceipt[]; earlierRecordsUnavailable?: boolean; earlierRecordsPruned?: boolean } | undefined;
    out.push({
      id: rec.id,
      agentId: '',
      sessionId,
      record: rec,
      status,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : nowIso,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : nowIso,
      ...(item.lastDelivery && typeof item.lastDelivery === 'object'
        ? { lastDelivery: item.lastDelivery as ScheduleDeliveryReceipt }
        : {}),
      deliveryHistory: {
        records: Array.isArray(rawHistory?.records) ? rawHistory.records : [],
        earlierRecordsUnavailable: Boolean(rawHistory?.earlierRecordsUnavailable),
        earlierRecordsPruned: Boolean(rawHistory?.earlierRecordsPruned),
      },
    });
  }
  return out;
}

function formatUtcDtStart(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function formatLocalDtStart(ms: number, tz: string, hh: number, mm: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms));
  const y = parts.find(p => p.type === 'year')?.value ?? '2026';
  const m = parts.find(p => p.type === 'month')?.value ?? '01';
  const d = parts.find(p => p.type === 'day')?.value ?? '01';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `DTSTART;TZID=${tz}:${y}${m}${d}T${pad(hh)}${pad(mm)}00`;
}

const WEEKDAY_MAP: Record<string, string> = {
  sun: 'SU', sunday: 'SU', '0': 'SU', '7': 'SU',
  mon: 'MO', monday: 'MO', '1': 'MO',
  tue: 'TU', tuesday: 'TU', '2': 'TU',
  wed: 'WE', wednesday: 'WE', '3': 'WE',
  thu: 'TH', thursday: 'TH', '4': 'TH',
  fri: 'FR', friday: 'FR', '5': 'FR',
  sat: 'SA', saturday: 'SA', '6': 'SA',
};

/** Best-effort translator converting structured `{ kind, ... }` schedule specs into RFC 5545 `DTSTART\nRRULE`. */
function synthesizeRRuleFromSpec(spec: unknown, timezone: string | undefined, nowMs: number): string | undefined {
  if (!spec || typeof spec !== 'object') return undefined;
  const s = spec as Record<string, unknown>;
  const kind = String(s.kind ?? '').toLowerCase();
  const tz = typeof s.timeZone === 'string' ? s.timeZone : (typeof s.timezone === 'string' ? s.timezone : timezone);
  if (kind === 'rrule' && typeof s.rrule === 'string') return s.rrule;
  if (kind === 'after') {
    const sec = Number(s.afterSeconds ?? s.seconds ?? 0);
    if (Number.isFinite(sec) && sec > 0) {
      return `DTSTART:${formatUtcDtStart(nowMs + sec * 1000)}\nRRULE:FREQ=DAILY;COUNT=1`;
    }
  }
  if (kind === 'at' && typeof s.at === 'string') {
    const targetMs = Date.parse(s.at);
    if (Number.isFinite(targetMs)) {
      return `DTSTART:${formatUtcDtStart(targetMs)}\nRRULE:FREQ=DAILY;COUNT=1`;
    }
  }
  if (kind === 'every') {
    const sec = Number(s.everySeconds ?? s.seconds ?? (typeof s.minutes === 'number' ? s.minutes * 60 : 0));
    if (Number.isFinite(sec) && sec >= 60) {
      const mins = Math.max(1, Math.round(sec / 60));
      return `DTSTART:${formatUtcDtStart(nowMs + 1000)}\nRRULE:FREQ=MINUTELY;INTERVAL=${mins}`;
    }
  }
  if (kind === 'daily' || kind === 'weekly') {
    const rawTime = String(s.time ?? '09:00');
    const [hhRaw, mmRaw] = rawTime.split(':');
    const hh = Number(hhRaw ?? 9);
    const mm = Number(mmRaw ?? 0);
    const effectiveTz = tz || 'UTC';
    const dtStart = effectiveTz === 'UTC'
      ? `DTSTART:${formatUtcDtStart(nowMs)}`
      : formatLocalDtStart(nowMs, effectiveTz, hh, mm);
    if (kind === 'daily') {
      return `${dtStart}\nRRULE:FREQ=DAILY;BYHOUR=${hh};BYMINUTE=${mm};BYSECOND=0`;
    }
    const days = Array.isArray(s.weekdays)
      ? s.weekdays.map(w => WEEKDAY_MAP[String(w).toLowerCase()]).filter(Boolean)
      : ['MO'];
    return `${dtStart}\nRRULE:FREQ=WEEKLY;BYDAY=${days.join(',') || 'MO'};BYHOUR=${hh};BYMINUTE=${mm};BYSECOND=0`;
  }
  return undefined;
}
