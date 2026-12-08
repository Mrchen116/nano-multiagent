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
  isRecurringScheduleRecord,
  resolveRecurringOccurrence,
  renderReminderFraming,
  renderRecurringReminderBatchFraming,
  ScheduleId,
  ScheduleInputError,
  MIN_EVERY_INTERVAL_SECONDS,
  MAX_TITLE_LENGTH,
  REQUIRED_TITLE_MESSAGE,
  scheduleTitle,
  createAfterScheduleRecord,
  createAtScheduleRecord,
  createEveryScheduleRecord,
  createDailyScheduleRecord,
  createWeeklyScheduleRecord,
  createCronScheduleRecord,
  type AtInput,
  type CronInput,
  type DailyInput,
  type ScheduleCatalogEntry,
  type SchedulePatch,
  type ScheduleRecord,
  type ScheduleTarget,
  type ScheduleTask,
  type ScheduleTiming,
  type WeeklyInput,
} from '@deepseek-ai/dsh-schedule';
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

export function toScheduleRecord(entry: ScheduleCatalogEntry | ScheduleRecord): ScheduleOutput<'list'>[number] {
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

export interface ScheduleSelectorInput {
  after_seconds?: number;
  every_seconds?: number;
  at?: AtInput;
  daily?: DailyInput;
  weekly?: WeeklyInput;
  cron?: CronInput;
  rrule?: string;
}

export function toScheduleTiming(args: ScheduleSelectorInput): ScheduleTiming {
  const selectors = [args.after_seconds, args.every_seconds, args.at, args.daily, args.weekly, args.cron, args.rrule]
    .filter(value => value !== undefined);
  if (selectors.length !== 1) throw new ScheduleInputError('invalid_selector', 'Provide exactly one scheduling rule.');
  if (args.after_seconds !== undefined) return { kind: 'after', after_seconds: args.after_seconds };
  if (args.at !== undefined) return { kind: 'at', at: args.at };
  if (args.every_seconds !== undefined) return { kind: 'every', every_seconds: args.every_seconds };
  if (args.daily !== undefined) return { kind: 'daily', daily: args.daily };
  if (args.weekly !== undefined) return { kind: 'weekly', weekly: args.weekly };
  if (args.cron !== undefined) return { kind: 'cron', cron: args.cron };
  return { kind: 'rrule', rrule: args.rrule! };
}

function sameScheduleRecord(left: ScheduleOutput<'list'>[number], right: unknown): boolean {
  if (!right || typeof right !== 'object') return false;
  try {
    const normalized = toScheduleRecord(right as ScheduleRecord);
    return normalized !== undefined && JSON.stringify(left) === JSON.stringify(normalized);
  } catch {
    return false;
  }
}

function buildLogicalScheduleRecord(
  id: ReturnType<typeof ScheduleId>,
  title: string,
  prompt: string,
  timing: ScheduleTiming,
  nowMs: number,
): ScheduleRecord {
  const normalizedTitle = scheduleTitle(title);
  switch (timing.kind) {
    case 'after':
      return createAfterScheduleRecord(id, prompt, timing.after_seconds, nowMs, normalizedTitle);
    case 'at':
      return createAtScheduleRecord(id, prompt, timing.at, nowMs, normalizedTitle);
    case 'every':
      if (typeof timing.every_seconds !== 'number' || !Number.isSafeInteger(timing.every_seconds)) {
        throw new ScheduleInputError('invalid_rule', 'every_seconds must be a safe integer.');
      }
      if (timing.every_seconds < MIN_EVERY_INTERVAL_SECONDS) {
        throw new ScheduleInputError('frequency_too_high', `every_seconds must be at least ${MIN_EVERY_INTERVAL_SECONDS}.`);
      }
      return createEveryScheduleRecord(id, prompt, timing.every_seconds, nowMs, normalizedTitle);
    case 'daily':
      return createDailyScheduleRecord(id, prompt, timing.daily, nowMs, normalizedTitle);
    case 'weekly':
      return createWeeklyScheduleRecord(id, prompt, timing.weekly, nowMs, normalizedTitle);
    case 'cron':
      return createCronScheduleRecord(id, prompt, timing.cron, nowMs, normalizedTitle);
    case 'rrule':
      throw new ScheduleInputError('invalid_rule', 'rrule schedules are not supported in logical clock mode.');
  }
}

function parseLogicalUpdateTiming(raw: unknown): ScheduleTiming {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ScheduleInputError('invalid_rule', 'timing must contain exactly kind and its matching selector.');
  }
  const value = raw as Record<string, unknown>;
  const selectors: Record<string, string> = {
    after: 'after_seconds',
    at: 'at',
    every: 'every_seconds',
    daily: 'daily',
    weekly: 'weekly',
    cron: 'cron',
    rrule: 'rrule',
  };
  const kind = typeof value.kind === 'string' ? value.kind : '';
  const selectorKey = selectors[kind];
  const keys = Object.keys(value);
  if (!selectorKey || keys.length !== 2 || !Object.hasOwn(value, selectorKey)) {
    throw new ScheduleInputError('invalid_rule', 'timing must contain exactly kind and its matching selector.');
  }
  return value as unknown as ScheduleTiming;
}

function sameScheduleRule(left: ScheduleRecord, right: ScheduleRecord): boolean {
  if (left.kind === 'after' && right.kind === 'at') return left.scheduledAt === right.scheduledAt;
  if (left.kind !== right.kind) return false;
  switch (left.kind) {
    case 'after': return right.kind === 'after' && left.afterSeconds === right.afterSeconds;
    case 'at': return right.kind === 'at' && left.scheduledAt === right.scheduledAt;
    case 'every': return right.kind === 'every' && left.everySeconds === right.everySeconds;
    case 'daily': return right.kind === 'daily' && left.time === right.time && left.timeZone === right.timeZone;
    case 'weekly': return right.kind === 'weekly' && left.time === right.time && left.timeZone === right.timeZone && JSON.stringify(left.weekdays) === JSON.stringify(right.weekdays);
    case 'cron': return right.kind === 'cron' && left.expression === right.expression && left.timeZone === right.timeZone;
    case 'rrule': return right.kind === 'rrule' && left.rrule === right.rrule;
  }
}

export async function createSessionSchedule(
  service: ScheduleService,
  sessionId: string,
  args: { title: string; prompt: string } & ScheduleSelectorInput,
  signal?: AbortSignal,
): Promise<ScheduleOutput<'create'>> {
  const created = await service.create({
    title: args.title,
    prompt: args.prompt,
    timing: toScheduleTiming(args),
    target: { kind: 'session', sessionId: SessionId(sessionId) },
  }, SessionId(sessionId), signal);
  return toScheduleRecord(created);
}

export async function listSessionSchedules(service: ScheduleService, sessionId: string): Promise<ScheduleOutput<'list'>> {
  const entries = await service.catalog();
  return entries
    .filter(entry => entry.status === 'active' && targetSessionId(entry.target) === sessionId)
    .map(toScheduleRecord);
}

export async function updateSessionSchedule(
  service: ScheduleService,
  sessionId: string,
  args: ScheduleInput<'update'>['args'],
  signal?: AbortSignal,
): Promise<ScheduleOutput<'update'>> {
  const id = ScheduleId(args.id);
  const current = await service.view({ id });
  if ('code' in current || targetSessionId(current.target) !== sessionId) {
    return { id: args.id, updated: false, code: 'schedule_not_found' };
  }
  if (current.status !== 'active' && args.change === undefined) {
    return { id: args.id, updated: false, code: 'schedule_ended' };
  }
  const currentRecord = toScheduleRecord(current);
  if (!sameScheduleRecord(currentRecord, args.expected)) {
    return { id: args.id, updated: false, code: 'schedule_conflict' };
  }
  const patch: SchedulePatch = {
    ...(args.title !== undefined ? { title: args.title } : {}),
    ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
    ...(args.change !== undefined ? { timing: args.change, ...(current.status !== 'active' ? { active: true } : {}) } : {}),
  };
  if (Object.keys(patch).length === 0) {
    return { id: args.id, updated: false, record: currentRecord };
  }
  try {
    const edited = await service.edit({
      id,
      action: 'update',
      patch,
      ...(current.updatedAt !== undefined ? { expectedUpdatedAt: current.updatedAt } : {}),
    }, SessionId(sessionId), signal);
    if ('code' in edited) return { id: args.id, updated: false, code: edited.code };
    if ('deleted' in edited) return { id: args.id, updated: false, code: 'schedule_not_found' };
    const nextRecord = toScheduleRecord(edited);
    const changed = !sameScheduleRecord(currentRecord, nextRecord) || current.status !== edited.status;
    return { id: args.id, updated: changed, record: nextRecord };
  } catch (error) {
    if (error instanceof ScheduleInputError) return { code: error.code, message: error.message };
    return { code: 'internal_error', message: 'The schedule operation failed.' };
  }
}

export async function deleteSessionSchedule(
  service: ScheduleService,
  sessionId: string,
  rawId: string,
  signal?: AbortSignal,
): Promise<ScheduleOutput<'delete'>> {
  const id = ScheduleId(rawId);
  const current = await service.view({ id });
  if ('code' in current || targetSessionId(current.target) !== sessionId) {
    return { id: rawId, deleted: false, code: 'schedule_not_found' };
  }
  const edited = await service.edit({ id, action: 'delete' }, SessionId(sessionId), signal);
  if ('deleted' in edited && edited.deleted) return { id: rawId, deleted: true };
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

  /** Close timer admission synchronously, before asynchronous owner teardown. */
  block(agentId: string, disabled: boolean): void { if (disabled) this.disabled.add(agentId); else this.disabled.delete(agentId); }
  constructor(private readonly ctx: Context, private readonly home: string, private readonly held: (agentId: string, action: string) => boolean = () => false) {}

  /** Enable isolated E2E logical clock mode before mounting schedule owners. */
  useClock(now: () => number): void {
    this.now = now;
    this.logicalClock = true;
  }

  get isLogicalClock(): boolean {
    return this.logicalClock;
  }

  private async mountService(owner: Owner): Promise<void> {
    if (owner.availabilityFiber) return;
    if (this.logicalClock) {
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

  /** Create a schedule anchored to the isolated E2E logical clock without unmounting schedule tools. */
  async createAtLogicalClock(
    agentId: string,
    sessionId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ScheduleOutput<'create'> | { code: string; message: string }> {
    const allowedKeys = new Set(['prompt', 'title', 'after_seconds', 'at', 'every_seconds', 'daily', 'weekly', 'cron', 'rrule']);
    const selectors = [args.after_seconds, args.at, args.every_seconds, args.daily, args.weekly, args.cron, args.rrule]
      .filter(v => v !== undefined).length;
    if (Object.keys(args).some(k => !allowedKeys.has(k)) || selectors !== 1) {
      return { code: 'invalid_selector', message: 'schedule_create accepts exactly one of after_seconds, at, every_seconds, daily, weekly, or cron.' };
    }
    if (typeof args.prompt !== 'string' || args.prompt.trim().length === 0) {
      return { code: 'invalid_prompt', message: 'prompt must be non-empty after trimming.' };
    }
    if (typeof args.title !== 'string' || args.title.trim().length === 0) {
      return { code: 'invalid_prompt', message: REQUIRED_TITLE_MESSAGE };
    }
    if (args.title.trim().length > MAX_TITLE_LENGTH) {
      return { code: 'invalid_prompt', message: `title must be at most ${MAX_TITLE_LENGTH} characters.` };
    }
    if (signal?.aborted) return { code: 'internal_error', message: 'The schedule operation failed.' };
    const nowMs = this.now();
    let record: ScheduleRecord;
    const id = ScheduleId(`schedule-${randomUUID()}`);
    try {
      const timing = toScheduleTiming(args as ScheduleSelectorInput);
      record = buildLogicalScheduleRecord(id, args.title, args.prompt, timing, nowMs);
    } catch (error) {
      return error instanceof ScheduleInputError
        ? { code: error.code, message: error.message }
        : { code: 'internal_error', message: 'The schedule operation failed.' };
    }
    const sid = SessionId(sessionId);
    const nowIso = new Date(nowMs).toISOString();
    return this.command(agentId, 'create', async owner => {
      if (!owner.availabilityFiber) throw new Error('Schedule service is unavailable');
      const domain = await owner.domain.open(scheduleDomain);
      try {
        signal?.throwIfAborted();
        await domain.table('tasks').put(id, {
          target: { kind: 'session', sessionId: sid },
          involvedSessionIds: [sid],
          record,
          status: 'active',
          createdAt: nowIso,
          updatedAt: nowIso,
          deliveryHistory: { records: [], earlierRecordsUnavailable: false, earlierRecordsPruned: false },
        });
      } finally {
        await domain.close();
      }
      return toScheduleRecord(record);
    });
  }

  /** List active session schedules projected under the isolated E2E logical clock. */
  async listAtLogicalClock(agentId: string, sessionId: string): Promise<ScheduleOutput<'list'>> {
    return this.command(agentId, 'list', async owner => {
      if (!owner.availabilityFiber) throw new Error('Schedule service is unavailable');
      const domain = await owner.domain.open(scheduleDomain);
      try {
        return [...domain.table('tasks').entries()]
          .filter(([, task]) => targetSessionId(task.target) === sessionId && task.status === 'active')
          .sort(([, a], [, b]) => a.record.scheduledAt.localeCompare(b.record.scheduledAt) || a.record.id.localeCompare(b.record.id))
          .map(([, task]) => toScheduleRecord(task.record));
      } finally {
        await domain.close();
      }
    });
  }

  /** Atomically update a session schedule anchored to the isolated E2E logical clock. */
  async updateAtLogicalClock(
    agentId: string,
    sessionId: string,
    args: ScheduleInput<'update'>['args'],
    signal?: AbortSignal,
  ): Promise<ScheduleOutput<'update'>> {
    if (signal?.aborted) return { code: 'internal_error', message: 'The schedule operation failed.' };
    const id = ScheduleId(args.id);
    const sid = SessionId(sessionId);
    return this.command(agentId, 'update', async owner => {
      if (!owner.availabilityFiber) throw new Error('Schedule service is unavailable');
      const domain = await owner.domain.open(scheduleDomain);
      try {
        signal?.throwIfAborted();
        const tasks = domain.table('tasks');
        const current = tasks.get(id);
        if (!current || targetSessionId(current.target) !== sessionId) {
          return { id: args.id, updated: false, code: 'schedule_not_found' };
        }
        if (current.status !== 'active' && args.change === undefined) {
          return { id: args.id, updated: false, code: 'schedule_ended' };
        }
        const currentRecord = toScheduleRecord(current.record);
        if (!sameScheduleRecord(currentRecord, args.expected)) {
          return { id: args.id, updated: false, code: 'schedule_conflict' };
        }
        if (args.title === undefined && args.prompt === undefined && args.change === undefined) {
          return { id: args.id, updated: false, record: currentRecord };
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
          if (args.change !== undefined) {
            const timing = parseLogicalUpdateTiming(args.change);
            const candidate = buildLogicalScheduleRecord(id, nextTitle, nextPrompt, timing, nowMs);
            if (current.status === 'active' && sameScheduleRule(current.record, candidate)) {
              nextRecord = { ...current.record, title: nextTitle, prompt: nextPrompt };
            } else {
              nextRecord = candidate;
              changedRule = true;
            }
          } else {
            nextRecord = { ...current.record, title: nextTitle, prompt: nextPrompt };
          }
        } catch (error) {
          return error instanceof ScheduleInputError
            ? { code: error.code, message: error.message }
            : { code: 'internal_error', message: 'The schedule operation failed.' };
        }
        const nextStatus = args.change !== undefined && current.status !== 'active' ? 'active' : current.status;
        const updatedAt = new Date(Math.max(nowMs, current.updatedAt ? Date.parse(current.updatedAt) + 1 : nowMs)).toISOString();
        const involvedSessionIds = current.involvedSessionIds.includes(sid)
          ? current.involvedSessionIds
          : [...current.involvedSessionIds, sid];
        const { pendingDelivery, ...kept } = current;
        await tasks.put(id, {
          ...kept,
          record: nextRecord,
          status: nextStatus,
          updatedAt,
          involvedSessionIds,
          ...(pendingDelivery === undefined || changedRule ? {} : { pendingDelivery }),
        });
        const nextOutput = toScheduleRecord(nextRecord);
        const changed = !sameScheduleRecord(currentRecord, nextOutput) || current.status !== nextStatus;
        return { id: args.id, updated: changed, record: nextOutput };
      } finally {
        await domain.close();
      }
    });
  }

  /** Delete a session schedule directly in scheduleDomain under the isolated E2E logical clock. */
  async deleteAtLogicalClock(agentId: string, sessionId: string, rawId: string): Promise<ScheduleOutput<'delete'>> {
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
            status: entry.status === 'active' ? 'active' as const : 'inactive' as const,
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
            status: task.status === 'active' ? 'active' as const : 'inactive' as const,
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
