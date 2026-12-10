import { createHash, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { Storage } from '@deepseek-ai/dsh-storage';
import * as StorageJson from '@deepseek-ai/dsh-storage-json';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import {
  ScheduleService,
  scheduleDomain,
  formatScheduleLocalTime,
  isRecurringScheduleRecord,
  resolveRecurringOccurrence,
  renderReminderFraming,
  renderRecurringReminderBatchFraming,
  ScheduleId,
  ScheduleInputError,
  MAX_TITLE_LENGTH,
  REQUIRED_TITLE_MESSAGE,
  scheduleTitle,
  type ScheduleCatalogEntry,
  type SchedulePatch,
  type ScheduleRecord,
  type ScheduleTarget,
  type ScheduleTask,
} from '@deepseek-ai/dsh-schedule';
import { RRule, isFourDigitYearInstant, type RecurrenceResult } from '@deepseek-ai/dsh-util-time';
import type { ScheduleInput, ScheduleOutput } from '@nano/product-contracts/runtime-rpc';
import { SessionId } from '@deepseek-ai/dsh-session';
import { scheduleOwnerRealm, scheduleRealm, type ScheduleOwnerHandle } from './features/cron.js';

type Fiber = ReturnType<Context['plugin']>;
interface Owner {
  ctx: Context;
  domain: StorageDomain.DomainFacility;
  fiber?: Fiber;
  availabilityFiber?: Fiber;
  schedule?: ScheduleService;
  chain: Promise<unknown>;
  storageFibers: Fiber[];
}

const provideScheduleOwner = (ctx: Context, handle: ScheduleOwnerHandle) => {
  ctx.provide('nanoScheduleOwner', handle);
};

export const NANO_DEFAULT_LIST_LIMIT = 20;
export const NANO_MAX_LIST_LIMIT = 100;

const RETENTION_DAYS = 30;
const RETENTION_RECORDS = 200;
const DAY_MS = 86_400_000;

function appendScheduleDelivery(
  task: ScheduleTask,
  receipt: { scheduledAt: string; deliveredAt: string; messageId: UserMessage['id']; targetSessionId: SessionId },
) {
  const history = task.deliveryHistory ?? {
    records: task.lastDelivery === undefined ? [] : [task.lastDelivery],
    earlierRecordsUnavailable: true,
    earlierRecordsPruned: false,
  };
  const appended = [...history.records, { ...receipt, prompt: task.record.prompt }];
  const floor = Date.parse(receipt.deliveredAt) - RETENTION_DAYS * DAY_MS;
  const retained = appended.filter(record => Date.parse(record.deliveredAt) >= floor).slice(-RETENTION_RECORDS);
  return {
    lastDelivery: receipt,
    deliveryHistory: {
      records: retained,
      earlierRecordsUnavailable: history.earlierRecordsUnavailable || retained.length !== appended.length,
      earlierRecordsPruned: Boolean(history.earlierRecordsPruned || retained.length !== appended.length),
    },
  };
}

export function targetSessionId(target: ScheduleTarget): string | undefined {
  return target.kind === 'session' || target.kind === 'new_once' ? target.sessionId : undefined;
}

export function toScheduleRecord(entry: ScheduleCatalogEntry | ScheduleRecord) {
  const { id, kind, title, prompt, scheduledAt } = entry;
  switch (kind) {
    case 'after': return { id, kind, title, prompt, afterSeconds: entry.afterSeconds, scheduledAt };
    case 'at': return { id, kind, title, prompt, scheduledAt };
    case 'every': return { id, kind, title, prompt, everySeconds: entry.everySeconds, scheduledAt };
    case 'daily': return { id, kind, title, prompt, time: entry.time, timeZone: entry.timeZone, scheduledAt };
    case 'weekly': return { id, kind, title, prompt, time: entry.time, timeZone: entry.timeZone, weekdays: [...entry.weekdays], scheduledAt };
    case 'cron': return { id, kind, title, prompt, expression: entry.expression, timeZone: entry.timeZone, scheduledAt };
    case 'rrule': return { id, kind, title, prompt, rrule: entry.rrule, scheduledAt };
  }
}

export function toScheduleSpec(
  entry: ScheduleOutput<'catalog'>[number] | ScheduleCatalogEntry | ScheduleRecord,
): ScheduleOutput<'jobs'>[number]['schedule'] {
  const { kind, scheduledAt } = entry;
  switch (kind) {
    case 'after': return { kind, afterSeconds: entry.afterSeconds, scheduledAt };
    case 'at': return { kind, scheduledAt };
    case 'every': return { kind, everySeconds: entry.everySeconds, scheduledAt };
    case 'daily': return { kind, time: entry.time, timeZone: entry.timeZone, scheduledAt };
    case 'weekly': return { kind, time: entry.time, timeZone: entry.timeZone, weekdays: [...entry.weekdays], scheduledAt };
    case 'cron': return { kind, expression: entry.expression, timeZone: entry.timeZone, scheduledAt };
    case 'rrule': return { kind, rrule: entry.rrule, scheduledAt };
  }
}

export function toModelTask(entry: ScheduleCatalogEntry): ScheduleOutput<'create'> {
  return {
    ...toScheduleRecord(entry),
    scheduledAtLocal: formatScheduleLocalTime(entry, entry.scheduledAt),
    status: entry.status,
    ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
    ...(entry.lastDelivery !== undefined ? {
      lastDelivery: {
        scheduledAt: entry.lastDelivery.scheduledAt,
        deliveredAt: entry.lastDelivery.deliveredAt,
        targetSessionId: entry.lastDelivery.targetSessionId,
      },
    } : {}),
  };
}

function taskToModelTask(task: ScheduleTask): ScheduleOutput<'create'> {
  return {
    ...toScheduleRecord(task.record),
    scheduledAtLocal: formatScheduleLocalTime(task.record, task.record.scheduledAt),
    status: task.status,
    ...(task.updatedAt !== undefined ? { updatedAt: task.updatedAt } : {}),
    ...(task.lastDelivery !== undefined ? {
      lastDelivery: {
        scheduledAt: task.lastDelivery.scheduledAt,
        deliveredAt: task.lastDelivery.deliveredAt,
        targetSessionId: task.lastDelivery.targetSessionId,
      },
    } : {}),
  };
}

function readRecurrence<T>(result: RecurrenceResult<T>): T {
  if (result.kind === 'accepted') return result.rule;
  const codes = { syntax: 'invalid_rule', time_zone: 'invalid_time_zone', density: 'frequency_too_high' } as const;
  throw new ScheduleInputError(codes[result.reason], result.detail, { cause: result.cause });
}

function buildRRuleRecord(
  id: ReturnType<typeof ScheduleId>,
  title: string,
  prompt: string,
  rrule: string,
  nowMs: number,
  rejectIneffectiveSetPositions: boolean,
): Extract<ScheduleRecord, { kind: 'rrule' }> {
  const normalizedTitle = scheduleTitle(title);
  const normalizedPrompt = prompt.trim();
  if (normalizedPrompt.length === 0) {
    throw new ScheduleInputError('invalid_prompt', 'prompt must be non-empty after trimming.');
  }
  const prepared = readRecurrence(RRule.parse(rrule, { rejectIneffectiveSetPositions }));
  if (!isFourDigitYearInstant(nowMs)) {
    throw new ScheduleInputError('time_out_of_range', 'The recurrence reference time is outside the supported range.');
  }
  const scheduledAt = prepared.next(nowMs);
  if (scheduledAt === undefined) {
    throw new ScheduleInputError('not_future', 'rrule must contain an occurrence strictly in the future.');
  }
  return Object.freeze({ id, kind: 'rrule', title: normalizedTitle, prompt: normalizedPrompt, rrule: prepared.expression, scheduledAt });
}

function parseListPageArgs(args?: { active?: boolean; limit?: number; offset?: number }): {
  active?: boolean;
  limit: number;
  offset: number;
} {
  const limit = args?.limit ?? NANO_DEFAULT_LIST_LIMIT;
  const offset = args?.offset ?? 0;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > NANO_MAX_LIST_LIMIT || !Number.isSafeInteger(offset) || offset < 0) {
    throw new ScheduleInputError('invalid_rule', `limit must be 1-${NANO_MAX_LIST_LIMIT} and offset must be a non-negative integer.`);
  }
  if (args?.active !== undefined && typeof args.active !== 'boolean') {
    throw new ScheduleInputError('invalid_rule', 'active must be a boolean when provided.');
  }
  return { ...(args?.active !== undefined ? { active: args.active } : {}), limit, offset };
}

function compareTasksForList(
  left: { status: string; scheduledAt: string; id: string },
  right: { status: string; scheduledAt: string; id: string },
): number {
  const leftActive = left.status === 'active' ? 0 : 1;
  const rightActive = right.status === 'active' ? 0 : 1;
  if (leftActive !== rightActive) return leftActive - rightActive;
  return left.scheduledAt.localeCompare(right.scheduledAt) || left.id.localeCompare(right.id);
}

export async function createSessionSchedule(
  service: ScheduleService,
  sessionId: string,
  args: { title: string; prompt: string; rrule: string },
  signal?: AbortSignal,
): Promise<ScheduleOutput<'create'>> {
  const created = await service.create({
    title: args.title,
    prompt: args.prompt,
    timing: { kind: 'rrule', rrule: args.rrule },
    target: { kind: 'session', sessionId: SessionId(sessionId) },
  }, SessionId(sessionId), signal);
  return toModelTask(created);
}

export async function listSessionSchedules(
  service: ScheduleService,
  sessionId: string,
  args?: { active?: boolean; limit?: number; offset?: number },
): Promise<ScheduleOutput<'list'>> {
  const page = parseListPageArgs(args);
  const entries = await service.catalog();
  const filtered = entries
    .filter(entry => targetSessionId(entry.target) === sessionId
      && (page.active === undefined || (page.active ? entry.status === 'active' : entry.status !== 'active')))
    .sort((a, b) => compareTasksForList(a, b));
  const slice = filtered.slice(page.offset, page.offset + page.limit).map(toModelTask);
  return {
    items: slice,
    shown: slice.length,
    total: filtered.length,
    limit: page.limit,
    offset: page.offset,
  };
}

export async function viewSessionSchedule(
  service: ScheduleService,
  sessionId: string,
  rawId: string,
): Promise<ScheduleOutput<'view'>> {
  const current = await service.view({ id: ScheduleId(rawId) });
  if ('code' in current || targetSessionId(current.target) !== sessionId) {
    return { id: rawId, code: 'schedule_not_found' };
  }
  return toModelTask(current);
}

export async function editSessionSchedule(
  service: ScheduleService,
  sessionId: string,
  args: ScheduleInput<'edit'>['args'],
  signal?: AbortSignal,
): Promise<ScheduleOutput<'edit'>> {
  const id = ScheduleId(args.id);
  const current = await service.view({ id });
  if ('code' in current || targetSessionId(current.target) !== sessionId) {
    return { id: args.id, code: 'schedule_not_found' };
  }
  const expected = args.expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt: args.expectedUpdatedAt };
  if (args.action === 'delete') {
    if (args.title !== undefined || args.prompt !== undefined || args.rrule !== undefined || args.active !== undefined) {
      return { code: 'invalid_selector', message: 'delete accepts only id, action, and expectedUpdatedAt.' };
    }
    const edited = await service.edit({ id, action: 'delete', ...expected }, SessionId(sessionId), signal);
    if ('deleted' in edited && edited.deleted) return { id: args.id, deleted: true };
    if ('code' in edited) return { id: args.id, code: edited.code };
    return { id: args.id, code: 'schedule_not_found' };
  }
  const patch: SchedulePatch = {
    ...(args.title !== undefined ? { title: args.title } : {}),
    ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
    ...(args.rrule !== undefined ? { timing: { kind: 'rrule', rrule: args.rrule } } : {}),
    ...(args.active !== undefined ? { active: args.active } : {}),
  };
  if (Object.keys(patch).length === 0) {
    return { code: 'invalid_selector', message: 'update requires at least one of title, prompt, rrule, or active.' };
  }
  try {
    const edited = await service.edit({ id, action: 'update', patch, ...expected }, SessionId(sessionId), signal);
    if ('code' in edited) return { id: args.id, code: edited.code };
    if ('deleted' in edited) return { id: args.id, code: 'schedule_not_found' };
    return toModelTask(edited);
  } catch (error) {
    if (error instanceof ScheduleInputError) return { code: error.code, message: error.message };
    return { code: 'internal_error', message: 'The schedule operation failed.' };
  }
}

export async function deleteSessionSchedule(
  service: ScheduleService,
  sessionId: string,
  rawId: string,
  expectedUpdatedAt?: string | null,
  signal?: AbortSignal,
): Promise<ScheduleOutput<'delete'>> {
  const id = ScheduleId(rawId);
  const current = await service.view({ id });
  if ('code' in current || targetSessionId(current.target) !== sessionId) {
    return { id: rawId, deleted: false, code: 'schedule_not_found' };
  }
  const edited = await service.edit({
    id,
    action: 'delete',
    ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
  }, SessionId(sessionId), signal);
  if ('deleted' in edited && edited.deleted) return { id: rawId, deleted: true };
  if ('code' in edited && edited.code === 'schedule_conflict') {
    return { id: rawId, deleted: false, code: 'schedule_conflict' };
  }
  return { id: rawId, deleted: false, code: 'schedule_not_found' };
}

/** Native storage realms keep each Agent's schedule table and timer independent. */
export class CronOwners {
  private readonly owners = new Map<string, Promise<Owner>>();
  private paused?: string[];
  private stopped = false;
  private readonly disabled = new Set<string>();
  private now = () => Date.now();
  private logicalClock = false;
  private hostBridge = false;

  /** Close timer admission synchronously, before asynchronous owner teardown. */
  block(agentId: string, disabled: boolean): void { if (disabled) this.disabled.add(agentId); else this.disabled.delete(agentId); }
  constructor(private readonly ctx: Context, private readonly home: string, private readonly held: (agentId: string, action: string) => boolean = () => false) {}

  /** Enable isolated E2E logical clock mode before mounting schedule owners. */
  useClock(now: () => number): void {
    this.now = now;
    this.logicalClock = true;
  }

  /** Delegate scheduling to the node-authoritative `HostScheduler` (never mount DSH `ScheduleService`). */
  useHostBridge(): void {
    this.hostBridge = true;
  }

  get isLogicalClock(): boolean {
    return this.logicalClock;
  }

  get isHostBridged(): boolean {
    return this.hostBridge;
  }

  private async mountService(owner: Owner): Promise<void> {
    if (owner.availabilityFiber) return;
    if (this.logicalClock || this.hostBridge) {
      // Logical-clock mode drives scheduleDomain directly on advanceClock; never mount
      // wall-clock ScheduleService (whose setTimeout timer would fire past-wall-clock tasks
      // and whose unmount/remount cycle would drop schedule_* tools mid-turn).
      owner.availabilityFiber = owner.ctx.plugin(provideScheduleOwner, { mode: 'logical' });
      await owner.availabilityFiber.await();
      return;
    }
    if (!owner.fiber) {
      owner.fiber = owner.ctx.plugin(ScheduleService, {});
      await owner.fiber.await();
      owner.schedule = await new Promise<ScheduleService>(resolve => {
        owner.fiber!.ctx.inject(['schedule'], child => { resolve(child.schedule); });
      });
      await owner.schedule.catalog();
    }
    owner.availabilityFiber = owner.ctx.plugin(provideScheduleOwner, { mode: 'native', schedule: owner.schedule! });
    await owner.availabilityFiber.await();
  }

  private async unmountService(owner: Owner): Promise<void> {
    if (owner.availabilityFiber) {
      await owner.availabilityFiber.dispose();
      owner.availabilityFiber = undefined;
    }
    if (!owner.fiber) return;
    await owner.fiber.dispose();
    owner.fiber = undefined;
    owner.schedule = undefined;
  }

  private owner(agentId: string): Promise<Owner> {
    let owner = this.owners.get(agentId);
    if (!owner) {
      owner = (async () => {
        const label = scheduleRealm(agentId);
        const ownerLabel = scheduleOwnerRealm(agentId);
        const ctx = this.ctx.isolate('schedule', label)
          .isolate('nanoScheduleOwner', ownerLabel)
          .isolate('storage', Symbol.for(`nano-storage:${agentId}`))
          .isolate('storageDomain', Symbol.for(`nano-storage-domain:${agentId}`))
          .isolate('storage.backend.json', Symbol.for(`nano-storage-json:${agentId}`));
        const storage = ctx.plugin(Storage); await storage.await();
        const json = ctx.plugin(StorageJson, { root: join(this.home, 'schedules', createHash('sha256').update(agentId).digest('hex')) }); await json.await();
        let domain!: StorageDomain.DomainFacility;
        // Keep both native dependencies in one fiber so isolated storage stays bound.
        const domainFiber = ctx.inject(['storage', 'storage.backend.json'], child => {
          domain = new StorageDomain.DomainFacility(child, { backend: 'json' });
          const unmount = child.storage.mount('domain', domain);
          child.effect(() => async () => { await domain.closeAll(); unmount(); });
          child.provide('storageDomain', domain);
        });
        await domainFiber.await();
        return { ctx, domain, chain: Promise.resolve(), storageFibers: [domainFiber, json, storage] };
      })();
      this.owners.set(agentId, owner);
    }
    return owner;
  }

  async setEnabled(agentId: string, enabled: boolean): Promise<void> {
    if (enabled && (this.stopped || this.disabled.has(agentId))) throw new Error('agent_disabled');
    const owner = await this.owner(agentId);
    const change = owner.chain.then(async () => {
      if (enabled && (this.stopped || this.disabled.has(agentId))) throw new Error('agent_disabled');
      if (enabled) await this.mountService(owner);
      else await this.unmountService(owner);
    });
    owner.chain = change.catch(() => {}); return change;
  }

  private async command<T>(agentId: string, action: string, run: (owner: Owner) => Promise<T>): Promise<T> {
    const owner = await this.owner(agentId);
    const result = owner.chain.then(() => {
      if (this.stopped || this.disabled.has(agentId) && !['catalog', 'history'].includes(action)) throw new Error('agent_disabled');
      if (this.held(agentId, action)) throw new Error('Capability is reserved by configuration');
      return run(owner);
    });
    owner.chain = result.catch(() => {});
    return result;
  }

  /** Create an RRULE schedule anchored to the isolated E2E logical clock without unmounting schedule tools. */
  async createAtLogicalClock(
    agentId: string,
    sessionId: string,
    args: { title?: unknown; prompt?: unknown; rrule?: unknown },
    signal?: AbortSignal,
  ): Promise<ScheduleOutput<'create'> | { code: string; message: string }> {
    if (typeof args.prompt !== 'string' || args.prompt.trim().length === 0) {
      return { code: 'invalid_prompt', message: 'prompt must be non-empty after trimming.' };
    }
    if (typeof args.title !== 'string' || args.title.trim().length === 0) {
      return { code: 'invalid_prompt', message: REQUIRED_TITLE_MESSAGE };
    }
    if (args.title.trim().length > MAX_TITLE_LENGTH) {
      return { code: 'invalid_prompt', message: `title must be at most ${MAX_TITLE_LENGTH} characters.` };
    }
    if (typeof args.rrule !== 'string') {
      return { code: 'invalid_rule', message: 'rrule must be a string.' };
    }
    if (signal?.aborted) return { code: 'internal_error', message: 'The schedule operation failed.' };
    const nowMs = this.now();
    const id = ScheduleId(`schedule-${randomUUID()}`);
    let record: ScheduleRecord;
    try {
      record = buildRRuleRecord(id, args.title, args.prompt, args.rrule, nowMs, true);
    } catch (error) {
      return error instanceof ScheduleInputError
        ? { code: error.code, message: error.message }
        : { code: 'internal_error', message: 'The schedule operation failed.' };
    }
    const sid = SessionId(sessionId);
    const nowIso = new Date(nowMs).toISOString();
    const task: ScheduleTask = {
      target: { kind: 'session', sessionId: sid },
      involvedSessionIds: [sid],
      record,
      status: 'active',
      createdAt: nowIso,
      updatedAt: nowIso,
      deliveryHistory: { records: [], earlierRecordsUnavailable: false, earlierRecordsPruned: false },
    };
    return this.command(agentId, 'create', async owner => {
      if (!owner.availabilityFiber) throw new Error('Schedule service is unavailable');
      const domain = await owner.domain.open(scheduleDomain);
      try {
        signal?.throwIfAborted();
        await domain.table('tasks').put(id, task);
      } finally {
        await domain.close();
      }
      return taskToModelTask(task);
    });
  }

  /** List session schedules projected under the isolated E2E logical clock. */
  async listAtLogicalClock(
    agentId: string,
    sessionId: string,
    args?: { active?: boolean; limit?: number; offset?: number },
  ): Promise<ScheduleOutput<'list'>> {
    const page = parseListPageArgs(args);
    return this.command(agentId, 'list', async owner => {
      if (!owner.availabilityFiber) throw new Error('Schedule service is unavailable');
      const domain = await owner.domain.open(scheduleDomain);
      try {
        const filtered = [...domain.table('tasks').entries()]
          .map(([, task]) => task)
          .filter(task => targetSessionId(task.target) === sessionId
            && (page.active === undefined || (page.active ? task.status === 'active' : task.status !== 'active')))
          .sort((a, b) => compareTasksForList(
            { status: a.status, scheduledAt: a.record.scheduledAt, id: a.record.id },
            { status: b.status, scheduledAt: b.record.scheduledAt, id: b.record.id },
          ));
        const slice = filtered.slice(page.offset, page.offset + page.limit).map(taskToModelTask);
        return {
          items: slice,
          shown: slice.length,
          total: filtered.length,
          limit: page.limit,
          offset: page.offset,
        };
      } finally {
        await domain.close();
      }
    });
  }

  /** View one session schedule projected under the isolated E2E logical clock. */
  async viewAtLogicalClock(agentId: string, sessionId: string, rawId: string): Promise<ScheduleOutput<'view'>> {
    const id = ScheduleId(rawId);
    return this.command(agentId, 'view', async owner => {
      if (!owner.availabilityFiber) throw new Error('Schedule service is unavailable');
      const domain = await owner.domain.open(scheduleDomain);
      try {
        const task = domain.table('tasks').get(id);
        if (!task || targetSessionId(task.target) !== sessionId) {
          return { id: rawId, code: 'schedule_not_found' };
        }
        return taskToModelTask(task);
      } finally {
        await domain.close();
      }
    });
  }

  /** Atomically edit (update/pause/resume/delete) a session schedule under the isolated E2E logical clock. */
  async editAtLogicalClock(
    agentId: string,
    sessionId: string,
    args: ScheduleInput<'edit'>['args'],
    signal?: AbortSignal,
  ): Promise<ScheduleOutput<'edit'>> {
    if (signal?.aborted) return { code: 'internal_error', message: 'The schedule operation failed.' };
    if (args.action === 'delete') {
      if (args.title !== undefined || args.prompt !== undefined || args.rrule !== undefined || args.active !== undefined) {
        return { code: 'invalid_selector', message: 'delete accepts only id, action, and expectedUpdatedAt.' };
      }
      const removed = await this.deleteAtLogicalClock(agentId, sessionId, args.id, args.expectedUpdatedAt);
      if (removed.deleted) return { id: args.id, deleted: true };
      return { id: args.id, code: removed.code };
    }
    if (args.title === undefined && args.prompt === undefined && args.rrule === undefined && args.active === undefined) {
      return { code: 'invalid_selector', message: 'update requires at least one of title, prompt, rrule, or active.' };
    }
    const id = ScheduleId(args.id);
    const sid = SessionId(sessionId);
    return this.command(agentId, 'edit', async owner => {
      if (!owner.availabilityFiber) throw new Error('Schedule service is unavailable');
      const domain = await owner.domain.open(scheduleDomain);
      try {
        signal?.throwIfAborted();
        const tasks = domain.table('tasks');
        const current = tasks.get(id);
        if (!current || targetSessionId(current.target) !== sessionId) {
          return { id: args.id, code: 'schedule_not_found' };
        }
        if (args.expectedUpdatedAt !== undefined && args.expectedUpdatedAt !== (current.updatedAt ?? null)) {
          return { id: args.id, code: 'schedule_conflict' };
        }
        const rawPrompt = args.prompt === undefined ? current.record.prompt : args.prompt;
        if (typeof rawPrompt !== 'string' || rawPrompt.trim().length === 0) {
          return { code: 'invalid_prompt', message: 'prompt must be non-empty after trimming.' };
        }
        const nowMs = this.now();
        let nextRecord: ScheduleRecord;
        let changedRule = false;
        try {
          const nextTitle = scheduleTitle(args.title === undefined ? current.record.title : args.title);
          const nextPrompt = rawPrompt.trim();
          const resuming = args.active === true;
          if (args.rrule !== undefined) {
            const prepared = readRecurrence(RRule.parse(args.rrule, { rejectIneffectiveSetPositions: true }));
            const sameExistingRule = current.record.kind === 'rrule' && current.record.rrule === prepared.expression;
            if (sameExistingRule && !resuming) {
              nextRecord = { ...current.record, title: nextTitle, prompt: nextPrompt };
            } else {
              nextRecord = buildRRuleRecord(id, nextTitle, nextPrompt, args.rrule, nowMs, true);
              changedRule = !sameExistingRule || nextRecord.scheduledAt !== current.record.scheduledAt;
            }
          } else if (resuming) {
            if (current.record.kind === 'rrule') {
              nextRecord = buildRRuleRecord(id, nextTitle, nextPrompt, current.record.rrule, nowMs, false);
              changedRule = nextRecord.scheduledAt !== current.record.scheduledAt;
            } else if (isRecurringScheduleRecord(current.record)) {
              const nextScheduledAt = Date.parse(current.record.scheduledAt) > nowMs
                ? current.record.scheduledAt
                : resolveRecurringOccurrence(current.record, nowMs).nextScheduledAt;
              if (nextScheduledAt === undefined) {
                throw new ScheduleInputError('not_future', 'The scheduled time must be strictly in the future.');
              }
              nextRecord = { ...current.record, title: nextTitle, prompt: nextPrompt, scheduledAt: nextScheduledAt };
              changedRule = nextScheduledAt !== current.record.scheduledAt;
            } else {
              if (Date.parse(current.record.scheduledAt) <= nowMs) {
                throw new ScheduleInputError('not_future', 'The scheduled time must be strictly in the future.');
              }
              nextRecord = { ...current.record, title: nextTitle, prompt: nextPrompt };
            }
          } else {
            nextRecord = { ...current.record, title: nextTitle, prompt: nextPrompt };
          }
        } catch (error) {
          return error instanceof ScheduleInputError
            ? { code: error.code, message: error.message }
            : { code: 'internal_error', message: 'The schedule operation failed.' };
        }
        let nextStatus = current.status;
        if (args.active === false) nextStatus = 'paused';
        else if (args.active === true || (changedRule && current.status === 'ended')) nextStatus = 'active';
        const updatedAt = new Date(Math.max(nowMs, current.updatedAt ? Date.parse(current.updatedAt) + 1 : nowMs)).toISOString();
        const involvedSessionIds = current.involvedSessionIds.includes(sid)
          ? current.involvedSessionIds
          : [...current.involvedSessionIds, sid];
        const { pendingDelivery, ...kept } = current;
        const nextTask: ScheduleTask = {
          ...kept,
          record: nextRecord,
          status: nextStatus,
          updatedAt,
          involvedSessionIds,
          ...(pendingDelivery === undefined || changedRule ? {} : { pendingDelivery }),
        };
        await tasks.put(id, nextTask);
        return taskToModelTask(nextTask);
      } finally {
        await domain.close();
      }
    });
  }

  /** Delete a session schedule directly in scheduleDomain under the isolated E2E logical clock. */
  async deleteAtLogicalClock(
    agentId: string,
    sessionId: string,
    rawId: string,
    expectedUpdatedAt?: string | null,
  ): Promise<ScheduleOutput<'delete'>> {
    const id = ScheduleId(rawId);
    return this.command(agentId, 'delete', async owner => {
      if (!owner.availabilityFiber) throw new Error('Schedule service is unavailable');
      const domain = await owner.domain.open(scheduleDomain);
      try {
        const tasks = domain.table('tasks');
        const current = tasks.get(id);
        if (!current || targetSessionId(current.target) !== sessionId) {
          return { id: rawId, deleted: false, code: 'schedule_not_found' };
        }
        if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== (current.updatedAt ?? null)) {
          return { id: rawId, deleted: false, code: 'schedule_conflict' };
        }
        await tasks.delete(id);
        return { id: rawId, deleted: true };
      } finally {
        await domain.close();
      }
    });
  }

  /** Drive due schedules up to nowMs using public @deepseek-ai/dsh-schedule framing and strict receipt invariants. */
  async advanceClock(
    agentIds: readonly string[],
    nowMs: number,
    deliver: (agentId: string, sessionId: string, message: UserMessage) => Promise<void>,
  ): Promise<number> {
    if (!this.logicalClock) throw new Error('Logical clock schedule advance is unavailable');
    let deliveredCount = 0;
    for (const agentId of agentIds) {
      if (this.stopped || this.disabled.has(agentId)) continue;
      const owner = await this.owner(agentId);
      const step = owner.chain.then(async () => {
        if (this.stopped || this.disabled.has(agentId) || !owner.availabilityFiber) return;
        const pendingDeliveries: { sessionId: string; message: UserMessage }[] = [];
        const domain = await owner.domain.open(scheduleDomain);
        try {
          const tasks = domain.table('tasks');
          const due = [...tasks.entries()]
            .map(([, task]) => task)
            .filter(task => task.status === 'active' && targetSessionId(task.target) !== undefined && Date.parse(task.record.scheduledAt) <= nowMs)
            .sort((a, b) => Date.parse(a.record.scheduledAt) - Date.parse(b.record.scheduledAt) || a.record.id.localeCompare(b.record.id));
          const handled = new Set<string>();
          const deliveredAt = new Date(nowMs).toISOString();
          for (const task of due) {
            if (handled.has(task.record.id)) continue;
            const sessionId = targetSessionId(task.target);
            if (!sessionId) continue;
            const targetSid = SessionId(sessionId);
            if (!isRecurringScheduleRecord(task.record)) {
              handled.add(task.record.id);
              const message = createUserMessage({
                content: [{ type: 'text', text: renderReminderFraming(task.record) }],
                source: { kind: 'schedule' },
              });
              await tasks.put(ScheduleId(task.record.id), {
                ...task,
                status: 'ended',
                updatedAt: deliveredAt,
                ...appendScheduleDelivery(task, {
                  scheduledAt: task.record.scheduledAt,
                  deliveredAt,
                  messageId: message.id,
                  targetSessionId: targetSid,
                }),
              });
              pendingDeliveries.push({ sessionId, message });
            } else {
              const group = due.filter(
                (candidate): candidate is ScheduleTask & { record: Extract<ScheduleTask['record'], { kind: 'every' | 'daily' | 'weekly' | 'cron' | 'rrule' }> } =>
                  targetSessionId(candidate.target) === sessionId && isRecurringScheduleRecord(candidate.record),
              );
              for (const member of group) handled.add(member.record.id);
              const occurrences = group.map(member => ({
                task: member,
                occurrence: resolveRecurringOccurrence(member.record, nowMs),
              }));
              const message = createUserMessage({
                content: [{
                  type: 'text',
                  text: renderRecurringReminderBatchFraming(occurrences.map(({ task: member, occurrence }) => ({
                    record: member.record,
                    occurrenceAt: occurrence.occurrenceAt,
                  }))),
                }],
                source: { kind: 'schedule' },
              });
              for (const { task: member, occurrence } of occurrences) {
                await tasks.put(ScheduleId(member.record.id), {
                  ...member,
                  record: {
                    ...member.record,
                    scheduledAt: occurrence.nextScheduledAt ?? occurrence.occurrenceAt,
                  },
                  status: occurrence.nextScheduledAt === undefined ? 'ended' : 'active',
                  updatedAt: deliveredAt,
                  ...appendScheduleDelivery(member, {
                    scheduledAt: occurrence.occurrenceAt,
                    deliveredAt,
                    messageId: message.id,
                    targetSessionId: targetSid,
                  }),
                });
              }
              pendingDeliveries.push({ sessionId, message });
            }
          }
        } finally {
          await domain.close();
        }
        for (const item of pendingDeliveries) {
          await deliver(agentId, item.sessionId, item.message);
          deliveredCount++;
        }
      });
      owner.chain = step.catch(() => {});
      await step;
    }
    return deliveredCount;
  }

  catalog(agentId: string): Promise<ScheduleOutput<'catalog'>> {
    return this.command(agentId, 'catalog', async owner => {
      if (owner.fiber) {
        const entries = await owner.schedule!.catalog();
        return entries.flatMap(entry => {
          const sessionId = targetSessionId(entry.target);
          if (!sessionId) return [];
          return [{
            ...toScheduleRecord(entry),
            sessionId,
            status: entry.status,
            ...(entry.lastDelivery ? { lastDelivery: {
              scheduledAt: entry.lastDelivery.scheduledAt,
              deliveredAt: entry.lastDelivery.deliveredAt,
              messageId: entry.lastDelivery.messageId,
            } } : {}),
          }];
        });
      }
      const domain = await owner.domain.open(scheduleDomain);
      try {
        return [...domain.table('tasks').entries()].flatMap(([, task]) => {
          const sessionId = targetSessionId(task.target);
          if (!sessionId) return [];
          return [{
            ...toScheduleRecord(task.record),
            sessionId,
            status: task.status,
            ...(task.lastDelivery ? { lastDelivery: {
              scheduledAt: task.lastDelivery.scheduledAt,
              deliveredAt: task.lastDelivery.deliveredAt,
              messageId: task.lastDelivery.messageId,
            } } : {}),
          }];
        });
      } finally { await domain.close(); }
    });
  }

  history(agentId: string, sessionId: string, id: string, limit = 20): Promise<ScheduleOutput<'history'>> {
    return this.command(agentId, 'history', async owner => {
      if (owner.fiber) {
        const current = await owner.schedule!.view({ id: ScheduleId(id) });
        if ('code' in current || targetSessionId(current.target) !== sessionId) return { id, code: 'schedule_not_found' };
        const res = await owner.schedule!.history({ id: ScheduleId(id), limit });
        if ('code' in res) return res;
        return {
          id: res.id,
          records: res.records.map(r => ({
            scheduledAt: r.scheduledAt,
            deliveredAt: r.deliveredAt,
            messageId: r.messageId,
            ...(r.prompt !== undefined ? { prompt: r.prompt } : {}),
          })),
          earlierRecordsUnavailable: res.earlierRecordsUnavailable,
          earlierRecordsPruned: res.earlierRecordsPruned,
          retention: res.retention,
          ...(res.nextBefore !== undefined ? { nextBefore: res.nextBefore } : {}),
        };
      }
      const domain = await owner.domain.open(scheduleDomain);
      try {
        const task = domain.table('tasks').get(ScheduleId(id));
        if (!task || targetSessionId(task.target) !== sessionId) return { id, code: 'schedule_not_found' };
        return {
          id,
          records: [...(task.deliveryHistory?.records ?? (task.lastDelivery ? [task.lastDelivery] : []))]
            .reverse()
            .slice(0, limit)
            .map(r => ({
              scheduledAt: r.scheduledAt,
              deliveredAt: r.deliveredAt,
              messageId: r.messageId,
              ...('prompt' in r && r.prompt !== undefined ? { prompt: r.prompt } : {}),
            })),
          earlierRecordsUnavailable: task.deliveryHistory?.earlierRecordsUnavailable ?? true,
        };
      } finally { await domain.close(); }
    });
  }

  withSchedule<T>(agentId: string, action: string, run: (schedule: ScheduleService) => Promise<T>): Promise<T> {
    return this.command(agentId, action, async owner => {
      if (!owner.fiber) throw new Error('Schedule service is unavailable');
      return run(owner.schedule!);
    });
  }

  /** Advance saved independent schedules before mounting timers; never replay missed occurrences. */
  async skipMissed(agentId: string, blockedSchedules: Set<string>, now = this.now()): Promise<void> {
    const owner = await this.owner(agentId);
    const domain = await owner.domain.open(scheduleDomain);
    try {
      const tasks = domain.table('tasks');
      for (const [id, task] of tasks.entries()) {
        if (task.status !== 'active') continue;
        if (blockedSchedules.has(id)) { await tasks.put(id, {...task, status: 'ended'}); continue; }
        if (Date.parse(task.record.scheduledAt) > now) continue;
        const next = isRecurringScheduleRecord(task.record) ? resolveRecurringOccurrence(task.record, now).nextScheduledAt : undefined;
        await tasks.put(id, next ? {...task, record: {...task.record, scheduledAt: next}} : {...task, status: 'ended'});
      }
    } finally { await domain.close(); }
  }
  /** Suspend timers without changing saved jobs or the user's Feature setting. */
  async pause(): Promise<void> {
    if (this.paused) return;
    this.paused = [];
    for (const [agentId, pending] of this.owners) {
      const owner = await pending;
      await owner.chain;
      if (owner.availabilityFiber || owner.fiber) { this.paused.push(agentId); await this.setEnabled(agentId, false); }
    }
  }
  /** Restore only timer owners that were enabled when the update acquired them. */
  async resume(): Promise<void> {
    const paused = this.paused;
    if (!paused) return;
    for (const agentId of paused) if (!this.disabled.has(agentId)) await this.setEnabled(agentId, true);
    this.paused = undefined;
  }
  /** Release a temporary catalog owner, or close a durable owner at shutdown. */
  async disposeAgent(agentId: string, removeData = false): Promise<void> {
    const pending = this.owners.get(agentId);
    if (pending) {
      const owner = await pending; await owner.chain; await this.unmountService(owner);
      for (const fiber of owner.storageFibers) await fiber.dispose();
      this.owners.delete(agentId);
    }
    if (removeData) await rm(join(this.home, 'schedules', createHash('sha256').update(agentId).digest('hex')), { recursive: true, force: true });
  }
  async dispose(): Promise<void> {
    this.stopped = true;
    for (const agentId of this.owners.keys()) await this.disposeAgent(agentId);
  }
}
