import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DEFAULT_DREAMING_SCHEDULE,
  isHumanProposalDecision,
  type AgentConfiguration,
} from '@nano/product-contracts';

export type AgentDreamingSettings = NonNullable<NonNullable<AgentConfiguration['knowledge']>['dreaming']>;
import {
  legacyInitialSeedMarker,
  memoryInitialSeedMarker,
  type MemoryDocuments,
} from './memory-documents.js';
import { MEMORY_INDEX_FILENAME } from './memory-index.js';

/** Exponential retry delays (5m -> 30m -> 2h) shared by DSH and external CLI/ACP Dreaming. */
export const DREAMING_RETRY_DELAYS_MS = [5 * 60_000, 30 * 60_000, 120 * 60_000] as const;

/** Maximum automatic retry attempts inside a single nightly window before unblocking `proactive_nightly`. */
export const DREAMING_MAX_NIGHTLY_RETRIES = 3;

/** Maximum retained task-context deduplication message IDs per Agent. */
export const DREAMING_MAX_INTEGRATED_TASK_IDS = 512;

/** Persisted scheduling metadata shared across DSH and external CLI/ACP Dreaming runners. */
export interface DreamingScheduleState {
  activationAt: number;
  lastAttempt?: number;
  lastSuccessAutomatic?: number;
  lastCompletedCycle?: string;
  lastConsolidatedCycle?: string;
  retryAt?: number;
  failures: number;
}

/** Nightly completion and retry snapshot used to gate `proactive_nightly` wakes. */
export interface DreamingNightlyStatus {
  completed: boolean;
  failures: number;
  retryAt?: number;
  nightWindowEndAt: number;
}

/** Portable Dreaming continuity snapshot transferred during `DSH <-> CLI` main-runtime hot-switches. */
export interface DreamingHandoffSnapshot {
  lastSuccessAutomatic?: number;
  lastCompletedCycle?: string;
  lastConsolidatedCycle?: string;
  integratedTaskContextIds?: string[];
  proactivitySignalsMd?: string | null;
}

/** Conservative shared token estimate for rendered text, including multibyte evidence. */
export function estimateDreamingInputTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3);
}

/** Normalize an IANA timezone string, falling back to host timezone and finally UTC. */
export function canonicalDreamingTimeZone(raw?: string): string {
  for (const candidate of [raw, Intl.DateTimeFormat().resolvedOptions().timeZone, 'UTC']) {
    if (!candidate) continue;
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: candidate }).resolvedOptions().timeZone;
    } catch {
      // Ignore malformed zone strings and fall back to host timezone.
    }
  }
  return 'UTC';
}

/** Extract wall-clock calendar fields in `timeZone`. */
export function localCalendarParts(ms: number, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find(part => part.type === type)?.value ?? '0');
  const hour = get('hour');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: hour === 24 ? 0 : hour,
    minute: get('minute'),
    second: get('second'),
  };
}

function zonedOffsetMs(ms: number, timeZone: string): number {
  const p = localCalendarParts(ms, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** Convert a local calendar date key (`YYYY-MM-DD`) and hour in `timeZone` to Unix milliseconds. */
export function zonedLocalToUtcMs(dateKey: string, hour: number, timeZone: string): number {
  const [year, month, day] = dateKey.split('-').map(Number) as [number, number, number];
  const naive = Date.UTC(year, month - 1, day, hour, 0, 0);
  const first = naive - zonedOffsetMs(naive, timeZone);
  return naive - zonedOffsetMs(first, timeZone);
}

/** Shift a `YYYY-MM-DD` date key by `days` calendar days. */
export function shiftDateKey(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Compute the anchored nightly cycle slot key (`[D anchorHour:00, D+1 anchorHour:00) -> D`). */
export function cycleSlotKey(ms: number, timeZone: string, anchorHour: number): string {
  const p = localCalendarParts(ms, timeZone);
  const dayShift = p.hour < anchorHour ? -1 : 0;
  return new Date(Date.UTC(p.year, p.month - 1, p.day + dayShift)).toISOString().slice(0, 10);
}

/** Compute whole calendar days between two `YYYY-MM-DD` keys (`newerKey - olderKey`). */
export function daysBetweenDateKeys(olderKey: string, newerKey: string): number {
  const [y1, m1, d1] = olderKey.split('-').map(Number) as [number, number, number];
  const [y2, m2, d2] = newerKey.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/** Compute next bounded exponential retry timestamp after `failures` consecutive failures (>= 1). */
export function nextDreamingRetryAt(nowMs: number, failures: number): number {
  const index = Math.max(0, Math.min(failures - 1, DREAMING_RETRY_DELAYS_MS.length - 1));
  return nowMs + DREAMING_RETRY_DELAYS_MS[index]!;
}

/** Compute effective consecutive failures within the current nightly slot (resets automatically on a new slot). */
export function effectiveNightlyFailures(
  state: DreamingScheduleState,
  currentSlot: string,
  timeZone: string,
  anchorHour: number,
): number {
  if (state.failures <= 0) return 0;
  if (state.lastAttempt === undefined) return state.failures;
  return cycleSlotKey(state.lastAttempt, timeZone, anchorHour) < currentSlot ? 0 : state.failures;
}

/** Evaluate next automatic admission instant (`dueAt`) and quiet gate (`quietAt`). */
export function evaluateDreamingTiming(input: {
  settings?: AgentDreamingSettings;
  state: DreamingScheduleState;
  lastActivityAt?: number;
  nowMs: number;
  timeZone: string;
}): { dueAt: number; quietAt: number; explicitInterval: boolean; currentSlot: string } {
  const tz = canonicalDreamingTimeZone(input.timeZone);
  const anchorHour = input.settings?.nightlyHour ?? DEFAULT_DREAMING_SCHEDULE.nightlyHour;
  const currentSlot = cycleSlotKey(input.nowMs, tz, anchorHour);
  const quietAt = (input.lastActivityAt ?? input.state.activationAt) + (input.settings?.quietMs ?? DEFAULT_DREAMING_SCHEDULE.quietMs);
  if (input.settings?.intervalMs !== undefined) {
    return {
      dueAt: Math.max(input.state.retryAt ?? 0, (input.state.lastSuccessAutomatic ?? input.state.activationAt) + input.settings.intervalMs),
      quietAt,
      explicitInterval: true,
      currentSlot,
    };
  }
  const completedSlot = input.state.lastCompletedCycle ?? cycleSlotKey(input.state.lastSuccessAutomatic ?? input.state.activationAt, tz, anchorHour);
  const slotFailures = effectiveNightlyFailures(input.state, currentSlot, tz, anchorHour);
  let targetSlot: string;
  if (completedSlot >= currentSlot) {
    targetSlot = shiftDateKey(completedSlot, 1);
  } else if (slotFailures >= DREAMING_MAX_NIGHTLY_RETRIES) {
    // Enforce single-night retry cap (3 attempts: initial + 5m + 30m -> stop until next day's 03:00 slot).
    targetSlot = shiftDateKey(currentSlot, 1);
  } else {
    const nextUnfinished = shiftDateKey(completedSlot, 1);
    // In step-wise evaluation now sits inside completedSlot; on real wake-from-sleep now is already in currentSlot.
    targetSlot = input.nowMs >= zonedLocalToUtcMs(currentSlot, anchorHour, tz) ? currentSlot : nextUnfinished;
  }
  const activeRetryAt = slotFailures > 0 && slotFailures < DREAMING_MAX_NIGHTLY_RETRIES ? (input.state.retryAt ?? 0) : 0;
  return {
    dueAt: Math.max(activeRetryAt, zonedLocalToUtcMs(targetSlot, anchorHour, tz)),
    quietAt,
    explicitInterval: false,
    currentSlot,
  };
}

/** Determine whether an automatic low-volume nightly cycle should silently defer consolidation. */
export function shouldDeferLowVolumeCycle(input: {
  settings?: AgentDreamingSettings;
  state: DreamingScheduleState;
  nowMs: number;
  timeZone: string;
  substantiveTokens: number;
  hasHumanTaskDecision: boolean;
  isInitialSeed: boolean;
  hasContinuation: boolean;
  hasRepoIssues: boolean;
  hasPendingChildMaterial: boolean;
  importPending: boolean;
  isAutomatic: boolean;
  completedInThisCycle: number;
}): { defer: boolean; currentSlot: string; minSourceTokens: number; maxDeferDays: number } {
  const tz = canonicalDreamingTimeZone(input.timeZone);
  const anchorHour = input.settings?.nightlyHour ?? DEFAULT_DREAMING_SCHEDULE.nightlyHour;
  const currentSlot = cycleSlotKey(input.nowMs, tz, anchorHour);
  const minSourceTokens = input.settings?.minSourceTokens ?? DEFAULT_DREAMING_SCHEDULE.minSourceTokens;
  const maxDeferDays = input.settings?.maxDeferDays ?? DEFAULT_DREAMING_SCHEDULE.maxDeferDays;
  if (
    !input.isAutomatic
    || input.settings?.intervalMs !== undefined
    || input.completedInThisCycle > 0
    || input.hasContinuation
    || input.importPending
    || input.hasRepoIssues
    || input.hasPendingChildMaterial
    || minSourceTokens <= 0
  ) {
    return { defer: false, currentSlot, minSourceTokens, maxDeferDays };
  }
  const baselineSlot =
    input.state.lastConsolidatedCycle
    ?? input.state.lastCompletedCycle
    ?? cycleSlotKey(input.state.lastSuccessAutomatic ?? input.state.activationAt, tz, anchorHour);
  const daysSinceConsolidated = daysBetweenDateKeys(baselineSlot, currentSlot);
  const defer =
    daysSinceConsolidated < maxDeferDays
    && !input.hasHumanTaskDecision
    && !input.isInitialSeed
    && input.substantiveTokens < minSourceTokens;
  return { defer, currentSlot, minSourceTokens, maxDeferDays };
}

/** Compute current nightly Dreaming completion & retry bounds for `proactive_nightly` gating. */
export function computeDreamingNightlyStatus(input: {
  enabled: boolean;
  active: boolean;
  settings?: AgentDreamingSettings;
  state?: DreamingScheduleState;
  nowMs: number;
  timeZone: string;
}): DreamingNightlyStatus {
  const tz = canonicalDreamingTimeZone(input.timeZone);
  const anchorHour = input.settings?.nightlyHour ?? DEFAULT_DREAMING_SCHEDULE.nightlyHour;
  const currentSlot = cycleSlotKey(input.nowMs, tz, anchorHour);
  const nightWindowEndAt = zonedLocalToUtcMs(currentSlot, 6, tz);
  if (!input.enabled || !input.state) {
    return { completed: true, failures: 0, nightWindowEndAt };
  }
  const slotFailures = effectiveNightlyFailures(input.state, currentSlot, tz, anchorHour);
  return {
    completed: !input.active && input.state.lastCompletedCycle === currentSlot,
    failures: slotFailures,
    retryAt: slotFailures > 0 ? input.state.retryAt : undefined,
    nightWindowEndAt,
  };
}

/** Return true when `proactive_nightly` should defer and wait for Dreaming to finish or exhaust retries. */
export function shouldDeferProactiveNightly(status: DreamingNightlyStatus): boolean {
  return !status.completed
    && status.failures < DREAMING_MAX_NIGHTLY_RETRIES
    && (status.retryAt ?? 0) < status.nightWindowEndAt;
}

/** Check whether a host-sourced JSONL task-context text contains a real human proposal decision. */
export function isHumanTaskRecord(text: string): boolean {
  return text.split('\n').some(line => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    try {
      const parsed = JSON.parse(trimmed);
      return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed) && isHumanProposalDecision(parsed as Record<string, unknown>));
    } catch {
      return false;
    }
  });
}

/** Determine whether a memory repository still holds only its initial empty seed. */
export async function isInitialSeedMemory(library: MemoryDocuments): Promise<boolean> {
  if (await library.entryIssue()) return true;
  const versions = await library.versions();
  if (
    Object.keys(versions).some(
      path => path !== 'MEMORY.md' && path !== 'knowledge/proactivity-signals.md' && path !== MEMORY_INDEX_FILENAME,
    )
  ) {
    return false;
  }
  const entry = await readFile(join(library.root, 'MEMORY.md'), 'utf8').catch(() => '');
  return !entry.trim() || entry.includes(memoryInitialSeedMarker) || entry.includes(legacyInitialSeedMarker);
}

function laterDateKey(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

/** Merge an incoming hot-switch handoff snapshot without resetting existing cycle or stream progress. */
export function mergeDreamingScheduleHandoff<T extends DreamingScheduleState & { integratedTaskContextIds?: string[] }>(
  current: T,
  incoming: DreamingHandoffSnapshot,
): T & { integratedTaskContextIds: string[] } {
  const nextCompleted = laterDateKey(current.lastCompletedCycle, incoming.lastCompletedCycle);
  const nextConsolidated = laterDateKey(current.lastConsolidatedCycle, incoming.lastConsolidatedCycle);
  const nextLastSuccess =
    incoming.lastSuccessAutomatic !== undefined && (current.lastSuccessAutomatic === undefined || incoming.lastSuccessAutomatic > current.lastSuccessAutomatic)
      ? incoming.lastSuccessAutomatic
      : current.lastSuccessAutomatic;
  const mergedIds = [
    ...new Set([
      ...(current.integratedTaskContextIds ?? []),
      ...(incoming.integratedTaskContextIds ?? []),
    ]),
  ].slice(-DREAMING_MAX_INTEGRATED_TASK_IDS);
  const cycleAdvanced = Boolean(
    incoming.lastCompletedCycle && (!current.lastCompletedCycle || incoming.lastCompletedCycle > current.lastCompletedCycle),
  );
  const merged: T & { integratedTaskContextIds: string[] } = {
    ...current,
    ...(nextLastSuccess !== undefined ? { lastSuccessAutomatic: nextLastSuccess } : {}),
    ...(nextCompleted !== undefined ? { lastCompletedCycle: nextCompleted } : {}),
    ...(nextConsolidated !== undefined ? { lastConsolidatedCycle: nextConsolidated } : {}),
    integratedTaskContextIds: mergedIds,
    failures: cycleAdvanced ? 0 : current.failures,
  };
  if (cycleAdvanced) delete merged.retryAt;
  return merged;
}

/**
 * Combine two optional Dreaming handoff snapshots (e.g., cold `dreaming-handoff.json` and live
 * `importHandoff`) before seeding a fresh target state, without pre-seeding wall-clock defaults.
 *
 * Args:
 *   first: Optional first handoff snapshot (for example from cold disk handoff).
 *   second: Optional second handoff snapshot (for example from live RPC handoff).
 * Returns:
 *   Combined handoff snapshot, or `undefined` if neither snapshot is provided.
 */
export function combineDreamingHandoffs(
  first?: DreamingHandoffSnapshot | null,
  second?: DreamingHandoffSnapshot | null,
): DreamingHandoffSnapshot | undefined {
  if (!first && !second) return undefined;
  if (!first) return second ?? undefined;
  if (!second) return first;
  const lastCompletedCycle = laterDateKey(first.lastCompletedCycle?.trim() || undefined, second.lastCompletedCycle?.trim() || undefined);
  const lastConsolidatedCycle = laterDateKey(first.lastConsolidatedCycle?.trim() || undefined, second.lastConsolidatedCycle?.trim() || undefined);
  const lastSuccessAutomatic =
    first.lastSuccessAutomatic !== undefined && second.lastSuccessAutomatic !== undefined
      ? Math.max(first.lastSuccessAutomatic, second.lastSuccessAutomatic)
      : (second.lastSuccessAutomatic ?? first.lastSuccessAutomatic);
  const integratedTaskContextIds = [
    ...new Set([
      ...(first.integratedTaskContextIds ?? []),
      ...(second.integratedTaskContextIds ?? []),
    ]),
  ].slice(-DREAMING_MAX_INTEGRATED_TASK_IDS);
  const proactivitySignalsMd =
    second.proactivitySignalsMd !== undefined && second.proactivitySignalsMd !== null && second.proactivitySignalsMd.trim()
      ? second.proactivitySignalsMd
      : first.proactivitySignalsMd;
  return {
    ...(lastSuccessAutomatic !== undefined ? { lastSuccessAutomatic } : {}),
    ...(lastCompletedCycle ? { lastCompletedCycle } : {}),
    ...(lastConsolidatedCycle ? { lastConsolidatedCycle } : {}),
    ...(integratedTaskContextIds.length ? { integratedTaskContextIds } : {}),
    ...(proactivitySignalsMd !== undefined ? { proactivitySignalsMd } : {}),
  };
}

/**
 * Resolve initial `lastCompletedCycle` and `lastConsolidatedCycle` when seeding a brand-new
 * Dreaming state from an optional incoming handoff snapshot.
 *
 * Preserves incoming cycles earlier than `nowMs` (such as a low-volume deferred day where
 * `lastConsolidatedCycle` intentionally lags behind `lastCompletedCycle` and wall-clock today)
 * instead of clobbering them with `cycleSlotKey(nowMs)` before merging. Empty strings are treated
 * as absent.
 *
 * Args:
 *   input: Current clock timestamp, canonical timezone, nightly anchor hour, and optional handoff snapshot.
 * Returns:
 *   Initial `{ lastCompletedCycle, lastConsolidatedCycle }` pair for the newly seeded state.
 */
export function resolveInitialDreamingCycles(input: {
  nowMs: number;
  timeZone: string;
  anchorHour: number;
  handoff?: DreamingHandoffSnapshot;
}): { lastCompletedCycle: string; lastConsolidatedCycle: string } {
  const fallbackCycle = cycleSlotKey(
    input.handoff?.lastSuccessAutomatic ?? input.nowMs,
    input.timeZone,
    input.anchorHour,
  );
  const lastCompletedCycle = input.handoff?.lastCompletedCycle?.trim() || fallbackCycle;
  const lastConsolidatedCycle = input.handoff?.lastConsolidatedCycle?.trim() || lastCompletedCycle;
  return { lastCompletedCycle, lastConsolidatedCycle };
}
