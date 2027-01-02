import { randomUUID } from 'node:crypto';
import { DEFAULT_DREAMING_SCHEDULE } from '@nano/product-contracts';
import { definitionsForRole, effectiveCapabilityFeatures } from '@nano/product-contracts/capabilities';
import {
  canonicalDreamingTimeZone,
  combineDreamingHandoffs,
  computeDreamingNightlyStatus,
  createMacOsSleepInhibitor,
  cycleSlotKey,
  detectSleepJump,
  DREAMING_MAX_INTEGRATED_TASK_IDS,
  evaluateDreamingTiming,
  isHumanTaskRecord,
  isInitialSeedMemory,
  mergeDreamingScheduleHandoff,
  nextDreamingRetryAt,
  resolveInitialDreamingCycles,
  shouldDeferLowVolumeCycle,
  type DreamingHandoffSnapshot,
  type DreamingNightlyStatus,
  type SleepInhibitor,
} from '@nano/cli-runtime';
import { lstat, mkdir, readFile, realpath, writeFile, readdir, chmod, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent';
import { SessionId, SessionSeq, snapshotSessionEvent } from '@deepseek-ai/dsh-session';
import { SUBAGENT_DESCRIPTOR_VERSION, type OneShotSubagentDescriptorData } from '@deepseek-ai/dsh-subagent';
import { createUserMessage, ToolCallId, type ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt';
import { capabilityDraft } from '../capability-state.js';
import { assembleAgentPrompt } from '../prompt-assembly.js';
import type { AgentConfiguration, SessionBinding } from '../index.js';
import type { DocumentMemory } from './document-memory.js';
import { MemorySources, commitSourceRange, selectChildMaterial, renderSessionMaterials, type ChildMaterial, type CycleTarget, type FrozenBatch } from './memory-sources.js';
import { dreamingDomain, dreamingStageTitles, type DreamingOwner, type DreamingPendingTaskContext, type DreamingRun, type TaskSummary } from './dreaming-state.js';
import {
  proactivityPolicyLimit,
  type MemoryDocuments,
} from './memory-documents.js';
export { isInitialSeedMemory };
import { MEMORY_INDEX_FILENAME } from './memory-index.js';
import { sameCanonicalPath } from './role-document.js';
import { atomicWrite } from './files.js';
import { runDreamingAgent, memoryDigest } from './dreaming-agent.js';
import { dreamingInputLimit, estimateInputTokens, type DreamingInput } from './dreaming-budget.js';
import { sourceConversations } from './memory-source-view.js';
import { assertDreamingSources, sourceDirectory } from './dreaming-history.js';
import type {} from '../product-bridge.js';
import type {} from '../trajectory-runs.js';

export const DEFAULT_DREAMING_TIMEOUT_MS = 60 * 60 * 1000;
const DREAMING_TIMEOUT_CODE = 'dreaming_timeout';
const DEFAULT_DREAMING_ABORT_GRACE_MS = 5_000;
const DREAMING_RUN_DIR_RETENTION_MS = 7 * 86_400_000;
const TERMINAL_DREAMING_STATES = new Set<DreamingRun['state']>(['completed', 'partial', 'failed', 'cancelled']);

function positiveMs(raw: number | undefined, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

async function awaitBounded(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const task = promise.catch(() => {});
  await Promise.race([
    task,
    new Promise<void>(resolve => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
}

interface Options {
  nativeEffort(config: AgentConfiguration): ReasoningEffortId | undefined;
  childConfiguration(sessionId: string): Promise<AgentConfiguration | undefined>;
  configOf(agent: Agent): AgentConfiguration | undefined; configs: Map<string, AgentConfiguration>; bindings: Map<string, SessionBinding>;
  held?(agentId: string): boolean; notify(): void;
  timeZone?(): string;
  resolveSession?(sessionId: string): Promise<Agent>;
  /** Maximum wall-clock duration for one Dreaming run before aborting and releasing locks (default 1 hour). */
  timeoutMs?: number;
  /** Grace window after timeout abort for teardown before force-releasing locks (default min(5s, max(50ms, timeoutMs))). */
  abortGraceMs?: number;
  /** Optional sleep inhibitor held while Dreaming runs are active (defaults to macOS caffeinate helper). */
  sleepInhibitor?: SleepInhibitor;
}
interface Active {
  automatic: boolean;
  controller: AbortController;
  promise: Promise<unknown>;
  handle?: AgentHandle;
  run?: DreamingRun;
  childRun?: DreamingRun;
  childWork?: Active;
  completedRunIds?: string[];
  maintenanceIds?: Set<string>;
  timedOut?: boolean;
  timeoutError?: Error;
  ownerFailureRecorded?: boolean;
  childRunPublished?: boolean;
  runPublished?: boolean;
  finalized?: boolean;
  rollbackUncommitted?: () => Promise<void>;
}
const key = (id: string) => Buffer.from(id).toString('base64url');
const summaryKey = (agentId: string, sessionId: string) => key(`${agentId}:${sessionId}`);

function textBlocksToString(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(block => {
      if (typeof block === 'string') return block;
      if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text') {
        return String((block as { text?: unknown }).text ?? '');
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function parseJsonObject(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

/** Estimate substantive conversational/reply tokens across frozen units, excluding protocol check shells. */
export function substantiveSourceTokens(units: readonly FrozenBatch['units'][number][]): number {
  const inboundReadCalls = new Set<string>();
  const chunks: string[] = [];
  for (const unit of units) {
    for (const raw of unit.events as Array<Record<string, unknown>>) {
      if (raw.type === 'source_text_continuation') {
        if (typeof raw.text === 'string' && raw.text.trim()) chunks.push(raw.text);
        continue;
      }
      if (raw.type === 'user/message' || raw.type === 'assistant/message') {
        const body = textBlocksToString(raw.content).trim();
        if (body) chunks.push(body);
        continue;
      }
      if (raw.type === 'tool/call') {
        const name = String(raw.name ?? '');
        const callId = String(raw.callId ?? '');
        const args = parseJsonObject(raw.arguments);
        if ((name === 'inbox' && args?.action === 'read') || name === 'read_messages') {
          if (callId) inboundReadCalls.add(callId);
        } else if (name === 'send_message' || name === 'send_user_message') {
          for (const field of ['text', 'content'] as const) {
            if (typeof args?.[field] === 'string' && args[field].trim()) chunks.push(args[field]);
          }
          if (args?.interactive !== undefined) chunks.push(JSON.stringify(args.interactive));
        }
        continue;
      }
      if (raw.type === 'tool/result' && raw.isError !== true && inboundReadCalls.has(String(raw.callId ?? ''))) {
        const rawText = textBlocksToString(raw.content).trim();
        if (!rawText) continue;
        const parsed = parseJsonObject(rawText);
        if (parsed && Array.isArray(parsed.messages)) {
          for (const msg of parsed.messages) {
            if (!msg || typeof msg !== 'object') continue;
            const m = msg as Record<string, unknown>;
            const msgBody = typeof m.content === 'string'
              ? m.content
              : Array.isArray(m.content)
                ? textBlocksToString(m.content)
                : typeof m.text === 'string'
                  ? m.text
                  : '';
            if (msgBody.trim()) chunks.push(msgBody);
          }
        } else if (!parsed || !Array.isArray(parsed.sources)) {
          chunks.push(rawText);
        }
      }
    }
  }
  return chunks.length ? estimateInputTokens(chunks.join('\n')) : 0;
}

/** Runs low-priority memory maintenance in a native empty-context execution. */
export class Dreaming {
  private readonly domain;
  private readonly sources: MemorySources;
  private readonly owners = new Map<string, Promise<DreamingOwner>>();
  private readonly active = new Map<string, Active>();
  private readonly lastActivity = new Map<string, number>();
  private readonly maintenance = new Set<string>();
  private foregroundRequests = 0;
  private stopped = false;
  private now = () => Date.now();
  private hostClock = false;
  // When a host logical clock is installed (evaluations), capture logical timestamps per session
  // event so Dreaming does not project host wall-clock SessionEvent.time into daily timelines.
  private readonly logicalEventTimes = new Map<string, Map<number, number>>();
  private readonly sleepInhibitor: SleepInhibitor;
  private readonly timer: ReturnType<typeof setInterval>;
  constructor(private readonly ctx: Context, private readonly documents: DocumentMemory, private readonly options: Options,
    private readonly readRole?: (config: AgentConfiguration) => Promise<string | undefined>) {
    this.sleepInhibitor = options.sleepInhibitor ?? createMacOsSleepInhibitor();
    this.domain = ctx.storageDomain.open(dreamingDomain);
    this.sources = new MemorySources(
      ctx,
      options.bindings,
      async (agentId, childId) => {
        // Workflow children persist their scoped configuration. Ordinary workers (including pinned-model
        // DSH workers and older ones without an override) are outside Dreaming; maintenance has its own catalog.
        const config = await options.childConfiguration(childId) ?? this.configuration(agentId);
        return config?.mode !== 'global' || (config.modelRouteFrozen === true && !config.pinnedWorkerModel);
      },
      (sessionId, event) => (this.hostClock ? (this.logicalEventTimes.get(sessionId)?.get(event.seq) ?? this.now()) : event.time),
    );
    documents.run = (agent, requestRef, importLegacy) => this.start(agent, false, requestRef, importLegacy);
    ctx.on('agent/created', async ({ agent }) => {
      const binding = options.bindings.get(agent.id);
      const config = binding && [...options.configs.values()].find(config => config.agentId === binding.agentId);
      if (config?.knowledge?.memoryMode !== 'legacy' && config) {
        const owner = await this.owner(config);
        if (binding && !owner.streams[binding.sessionId]) {
          const baselines = await this.sources.baseline(config.agentId);
          owner.streams[binding.sessionId] = baselines[binding.sessionId]!;
          await this.saveOwner(config.agentId, owner);
        }
      }
    });
    ctx.on('session/event', (session, event) => {
      if (this.hostClock) {
        let bySeq = this.logicalEventTimes.get(session.id);
        if (!bySeq) { bySeq = new Map(); this.logicalEventTimes.set(session.id, bySeq); }
        bySeq.set(event.seq, this.now());
      }
      const binding = options.bindings.get(session.id);
      if (!binding) return;
      if (event.type === 'user/message' || event.type === 'tool/result') this.recordActivity(binding.agentId);
      if (event.type === 'step/end' && !this.hostClock) void this.tick(binding.agentId).catch(() => {});
    });
    const self = this;
    ctx.on('llm/stream', async function* (request, next) {
      const foreground = !self.maintenance.has(String(request.sessionId));
      if (foreground) self.foregroundRequests++;
      try { yield* next(); } finally { if (foreground) self.foregroundRequests--; }
    }, { prepend: true });
    let lastTickWallMs = Date.now();
    this.timer = setInterval(() => {
      const nowWallMs = Date.now();
      const jumpMs = detectSleepJump(lastTickWallMs, nowWallMs);
      lastTickWallMs = nowWallMs;
      if (jumpMs !== undefined) {
        this.ctx.logger?.('nano-dreaming')?.warn?.(
          `Detected host wall-clock sleep jump of ${Math.round(jumpMs / 1000)}s during Dreaming scheduler tick (activeRuns=${this.active.size}).`,
        );
      }
      for (const config of new Set(options.configs.values())) void this.tick(config.agentId).catch(() => {});
    }, 1000);
    this.timer.unref(); ctx.effect(() => () => { clearInterval(this.timer); this.sleepInhibitor.dispose(); });
  }
  /** Use a host-driven clock before initializing any owner.
   *
   * Args:
   *   now: Monotonic logical time in Unix milliseconds. The host must call tick explicitly.
   * Raises:
   *   Error: An owner has already been initialized.
   * Side Effects:
   *   Disables timer and completed-step admission for this isolated service instance.
   */
  useClock(now: () => number): void {
    if (this.owners.size) throw new Error('Install the maintenance clock before initializing owners.');
    this.now = now; this.hostClock = true; clearInterval(this.timer);
  }

  /** Record completed source activity without replaying historical business tools. */
  recordActivity(agentId: string, at = this.now()): void { this.lastActivity.set(agentId, at); }

  /** Return the earliest idle-owner admission time, or undefined when maintenance is disabled. */
  async nextAutomaticAt(agentId: string): Promise<number | undefined> {
    const config = this.configuration(agentId);
    if (this.stopped || !config || config.knowledge?.memoryMode === 'legacy' || config.features?.dreaming === false || this.options.held?.(agentId)) return;
    const timing = this.automaticTiming(config, await this.owner(config), this.now());
    return Math.max(timing.dueAt, timing.quietAt);
  }

  /** Wait only for work already admitted; never start an additional maintenance cycle. */
  async whenIdle(agentId: string): Promise<unknown> { return this.active.get(agentId)?.promise; }

  /** Return persisted Dreaming owner state for snapshot export without opening a duplicate domain handle.
   *
   * Args:
   *   agentId: Agent identifier whose persisted owner record is requested.
   * Returns:
   *   Stored protocol-2 owner record, or undefined if not initialized yet.
   */
  async ownerState(agentId: string): Promise<DreamingOwner | undefined> {
    return (await this.domain).table('owners').get(key(agentId));
  }

  /** Report whether the current 03:00 nightly slot has completed, plus retry bounds for proactive_nightly gating. */
  async nightlyStatus(agentId: string, now = this.now()): Promise<DreamingNightlyStatus> {
    const tz = this.effectiveTimeZone();
    const config = this.configuration(agentId);
    const enabled = Boolean(config && config.knowledge?.memoryMode !== 'legacy' && config.features?.dreaming !== false);
    const owner = enabled && config ? await this.owner(config) : undefined;
    return computeDreamingNightlyStatus({
      enabled,
      active: this.active.has(agentId),
      settings: config?.knowledge?.dreaming,
      state: owner,
      nowMs: now,
      timeZone: tz,
    });
  }

  /** Export persisted cycle and task-dedup metadata for a `DSH -> CLI` runtime hot-switch. */
  async exportHandoff(agentId: string): Promise<DreamingHandoffSnapshot | null> {
    const saved = await this.ownerState(agentId);
    if (!saved) return null;
    return {
      ...(saved.lastSuccessAutomatic !== undefined ? { lastSuccessAutomatic: saved.lastSuccessAutomatic } : {}),
      ...(saved.lastCompletedCycle !== undefined ? { lastCompletedCycle: saved.lastCompletedCycle } : {}),
      ...(saved.lastConsolidatedCycle !== undefined ? { lastConsolidatedCycle: saved.lastConsolidatedCycle } : {}),
      ...(saved.integratedTaskContextIds?.length ? { integratedTaskContextIds: [...saved.integratedTaskContextIds] } : {}),
    };
  }

  /** Merge incoming `CLI -> DSH` handoff metadata without resetting protocol-2 stream progress. */
  async importHandoff(agentId: string, snapshot: DreamingHandoffSnapshot): Promise<{ merged: boolean }> {
    const config = this.configuration(agentId);
    if (!config) return { merged: false };
    const current = await this.owner(config, snapshot);
    const merged = mergeDreamingScheduleHandoff(current, snapshot);
    Object.assign(current, merged);
    if (merged.retryAt === undefined) delete current.retryAt;
    await this.saveOwner(agentId, current);
    return { merged: true };
  }

  private effectiveTimeZone(): string {
    return canonicalDreamingTimeZone(this.options.timeZone?.());
  }

  private automaticTiming(config: AgentConfiguration, owner: DreamingOwner, now = this.now()) {
    return evaluateDreamingTiming({
      settings: config.knowledge?.dreaming,
      state: owner,
      lastActivityAt: this.lastActivity.get(config.agentId),
      nowMs: now,
      timeZone: this.effectiveTimeZone(),
    });
  }

  get busy() { return this.active.size > 0; }
  private configuration(agentId: string) { return [...this.options.configs.values()].find(config => config.agentId === agentId); }
  private async resolveAgentHome(config: AgentConfiguration): Promise<string | undefined> {
    if (config.agentHome) return config.agentHome;
    if (typeof this.documents?.forConfig === 'function') {
      return (await this.documents.forConfig(config)).agentHome;
    }
    return undefined;
  }
  private async readColdHandoff(
    agentHome: string | undefined,
  ): Promise<{ path: string; snapshot: DreamingHandoffSnapshot | null } | null> {
    if (!agentHome) return null;
    const handoffPath = join(agentHome, 'maintenance/dreaming-handoff.json');
    let parsed: DreamingHandoffSnapshot | undefined;
    try {
      parsed = JSON.parse(await readFile(handoffPath, 'utf8')) as DreamingHandoffSnapshot;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    return { path: handoffPath, snapshot: parsed && typeof parsed === 'object' ? parsed : null };
  }
  private async clearColdHandoff(handoffPath: string | undefined): Promise<void> {
    if (!handoffPath) return;
    await rm(handoffPath, { force: true }).catch(() => {});
  }
  private async owner(config: AgentConfiguration, incomingHandoff?: DreamingHandoffSnapshot): Promise<DreamingOwner> {
    const existing = this.owners.get(config.agentId); if (existing) return existing;
    const promise = (async () => {
      const tz = this.effectiveTimeZone();
      const anchorHour = config.knowledge?.dreaming?.nightlyHour ?? DEFAULT_DREAMING_SCHEDULE.nightlyHour;
      const table = (await this.domain).table('owners'); const saved = table.get(key(config.agentId)); if (saved) {
        if (saved.protocol !== 2) throw new Error('Dreaming state needs the offline protocol-2 migration before maintenance can run.');
        let dirtyOwner = false;
        if (saved.lastCompletedCycle === undefined) {
          saved.lastCompletedCycle = cycleSlotKey(saved.lastSuccessAutomatic ?? saved.activationAt, tz, anchorHour);
          dirtyOwner = true;
        }
        if (saved.lastConsolidatedCycle === undefined) {
          saved.lastConsolidatedCycle = saved.lastCompletedCycle;
          dirtyOwner = true;
        }
        const agentHome = await this.resolveAgentHome(config);
        const cold = await this.readColdHandoff(agentHome);
        if (cold?.snapshot) {
          const merged = mergeDreamingScheduleHandoff(saved, cold.snapshot);
          Object.assign(saved, merged);
          if (merged.retryAt === undefined) delete saved.retryAt;
          dirtyOwner = true;
        }
        if (dirtyOwner) await table.put(key(config.agentId), saved);
        if (cold) await this.clearColdHandoff(cold.path);
        return saved;
      }
      const agentHome = await this.resolveAgentHome(config);
      let imported: Partial<DreamingOwner> | undefined;
      if (agentHome) {
        try { imported = JSON.parse(await readFile(join(agentHome, 'maintenance/dreaming-state.json'), 'utf8')) as DreamingOwner; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
      const cold = await this.readColdHandoff(agentHome);
      const activationAt = imported?.activationAt ?? this.now();
      const combinedHandoff = imported ? undefined : combineDreamingHandoffs(cold?.snapshot, incomingHandoff);
      const { lastCompletedCycle, lastConsolidatedCycle } = imported
        ? {
            lastCompletedCycle: imported.lastCompletedCycle?.trim() || cycleSlotKey(imported.lastSuccessAutomatic ?? activationAt, tz, anchorHour),
            lastConsolidatedCycle: imported.lastConsolidatedCycle?.trim() || (imported.lastCompletedCycle?.trim() || cycleSlotKey(imported.lastSuccessAutomatic ?? activationAt, tz, anchorHour)),
          }
        : resolveInitialDreamingCycles({ nowMs: activationAt, timeZone: tz, anchorHour, handoff: combinedHandoff });
      const initialLastSuccess = imported?.lastSuccessAutomatic ?? combinedHandoff?.lastSuccessAutomatic;
      const initialTaskIds = imported
        ? (Array.isArray(imported.integratedTaskContextIds) ? imported.integratedTaskContextIds : undefined)
        : (combinedHandoff?.integratedTaskContextIds?.length
            ? [...new Set(combinedHandoff.integratedTaskContextIds)].slice(-DREAMING_MAX_INTEGRATED_TASK_IDS)
            : undefined);
      const owner: DreamingOwner = {
        protocol: 2,
        integrated: {},
        ...(initialTaskIds ? { integratedTaskContextIds: initialTaskIds } : {}),
        activationAt,
        ...(initialLastSuccess !== undefined ? { lastSuccessAutomatic: initialLastSuccess } : {}),
        lastCompletedCycle,
        lastConsolidatedCycle,
        streams: imported?.streams ?? await this.sources.baseline(config.agentId),
        rotation: 0,
        failures: 0,
      };
      if (imported && cold?.snapshot) {
        const merged = mergeDreamingScheduleHandoff(owner, cold.snapshot);
        Object.assign(owner, merged);
        if (merged.retryAt === undefined) delete owner.retryAt;
      }
      await table.put(key(config.agentId), owner);
      if (cold) await this.clearColdHandoff(cold.path);
      return owner;
    })();
    this.owners.set(config.agentId, promise);
    try { return await promise; } catch (error) { this.owners.delete(config.agentId); throw error; }
  }
  private async saveOwner(agentId: string, owner: DreamingOwner) { await (await this.domain).table('owners').put(key(agentId), owner); }
  private async saveRun(run: DreamingRun, notify = true) {
    await (await this.domain).table('runs').put(run.id, {
      ...run,
      ...(run.pendingTaskContext ? { pendingTaskContext: run.pendingTaskContext.map(item => ({ ...item, text: '' })) } : {}),
      batch: { ...run.batch, units: run.batch.units.map(unit => ({ ...unit, events: [] })) },
    });
    if (notify) this.options.notify();
  }
  /** Automatic admission never reserves the root Agent for the model call. */
  async tick(agentId: string, now = this.now()): Promise<unknown> {
    const config = this.configuration(agentId);
    const active = this.active.get(agentId);
    if (active) {
      if (this.options.held?.(agentId) || config?.knowledge?.enabled === false || config?.knowledge?.memoryMode === 'legacy' || active.automatic && config?.features?.dreaming === false) active.controller.abort();
      return;
    }
    if (this.stopped || !config || config.knowledge?.enabled === false || config.knowledge?.memoryMode === 'legacy' || config.features?.dreaming === false || this.options.held?.(agentId)) return;
    const agentBindings = [...this.options.bindings.values()].filter(binding => binding.agentId === agentId);
    let parent = agentBindings.map(binding => this.ctx.agents.get(SessionId(binding.sessionId))).find(Boolean);
    // Keep cold unactivated Agents zero-I/O on periodic ticks; only inspect persisted owners or live sessions.
    if (!parent && !this.owners.has(agentId) && !(await this.domain).table('owners').get(key(agentId))) return;
    const timing = this.automaticTiming(config, await this.owner(config), now);
    if (now < timing.dueAt) return;
    const quiet = now >= timing.quietAt;
    if (this.foregroundRequests > 0) return;
    if (!timing.explicitInterval && !quiet) return;
    if (!parent && this.options.resolveSession) {
      for (const binding of agentBindings) {
        if (!await this.ctx.sessionPersistence.stat(SessionId(binding.sessionId))) continue;
        parent = await this.options.resolveSession(binding.sessionId);
        break;
      }
    }
    if (!parent) return;
    if (timing.explicitInterval && !quiet && parent.status === 'idle') return;
    return this.start(parent, true);
  }
  private async refreshSources(parent: Agent, config: AgentConfiguration, signal: AbortSignal, includePendingTaskContext = false): Promise<DreamingPendingTaskContext[]> {
    const effectiveFeatures = effectiveCapabilityFeatures(
      capabilityDraft(config),
      definitionsForRole(Boolean(config.personal), undefined, config.mode === 'global' ? 'global' : 'single_thread'),
    );
    const canPrefetchGlobalTaskContext = config.mode === 'global'
      && includePendingTaskContext
      && effectiveFeatures.task_graph === true
      && (!config.toolAllowlist || config.toolAllowlist.includes('task_graph'));
    if (!config.personal && !canPrefetchGlobalTaskContext) return [];
    if (config.personal) await this.documents.sourcesPending(config.agentId);
    let response: { pendingTaskContext?: unknown } | undefined;
    try {
      response = await this.ctx.nanoProduct.call(
        'memory.sources.refresh',
        includePendingTaskContext ? { includePendingTaskContext: true } : {},
        { agent: parent, signal, callId: ToolCallId(`dreaming-policy-${randomUUID()}`) },
      ) as { pendingTaskContext?: unknown } | undefined;
    } catch (error) {
      // PA source eligibility is fail-closed; non-PA Global has no source ACL table and only prefetches unconsumed task-context when the host exposes memory.sources.refresh.
      if (config.personal || signal.aborted) throw error;
      return [];
    }
    if (!includePendingTaskContext || !Array.isArray(response?.pendingTaskContext)) return [];
    return response.pendingTaskContext.filter((item): item is DreamingPendingTaskContext =>
      !!item && typeof item === 'object'
      && typeof (item as DreamingPendingTaskContext).messageId === 'string'
      && typeof (item as DreamingPendingTaskContext).conversationId === 'string'
      && typeof (item as DreamingPendingTaskContext).timeMs === 'number'
      && typeof (item as DreamingPendingTaskContext).text === 'string');
  }
  /** Associate chat evidence with original IM IDs without inferring an actor from prose. */
  private async readTaskSignals(parent:Agent, batch:FrozenBatch, signal:AbortSignal) {
    type Signal = {messageId:string;ref?:string;human:boolean};
    const items: Signal[]=[];
    const calls:{sessionId:string;callId:string}[]=[];
    for(const unit of batch.units) {
      for(const raw of unit.events as Record<string,unknown>[]) {
        const record=raw.type==='source_text_continuation'?raw.source as Record<string,unknown>:raw;
        const source=record?.source as {taskSignals?:Signal[];kind?:string;channel?:string;messageId?:string}|undefined;
        if(source?.taskSignals)items.push(...source.taskSignals);
        if(source?.kind==='nano-system' && source.channel==='task-context' && source.messageId) {
          items.push({messageId:source.messageId,human:isHumanTaskRecord(textBlocksToString(record.content))});
        }
        if(record?.type==='tool/result' && !record.isError && typeof record.callId==='string'
          && textBlocksToString(record.content).includes('task_graph')) {
          calls.push({sessionId:unit.sessionId,callId:record.callId});
        }
      }
    }
    if(calls.length && this.options.configOf(parent)?.mode==='global') {
      const reply=await this.ctx.nanoProduct.call('memory.sources.refresh',{taskReads:calls},
        {agent:parent,signal,callId:ToolCallId('dreaming-reads-'+randomUUID())}) as {taskSignals?:Signal[]};
      items.push(...(reply.taskSignals??[]));
    }
    return items;
  }

  /** Manually requested work bypasses automatic timing, not scope, budgets or lifecycle. */
  start(parent: Agent, automatic: boolean, _requestRef?: string, importLegacy = false): Promise<unknown> {
    const config = this.options.configOf(parent);
    if (!config || config.knowledge?.memoryMode === 'legacy' || this.stopped || this.options.held?.(config.agentId)) return Promise.reject(new Error('Document maintenance is not available.'));
    if (automatic && config.features?.dreaming === false) return Promise.reject(new Error('Automatic Dreaming is disabled.'));
    const prior = this.active.get(config.agentId); if (prior) return Promise.resolve({ accepted: false, reason: 'maintenance_already_running' });
    const timeoutMs = positiveMs(this.options.timeoutMs, DEFAULT_DREAMING_TIMEOUT_MS);
    const abortGraceMs = positiveMs(this.options.abortGraceMs, Math.min(DEFAULT_DREAMING_ABORT_GRACE_MS, Math.max(50, timeoutMs)));
    const forceDelayMs = abortGraceMs * 3;
    const controller = new AbortController();
    const completedRunIds: string[] = [];
    const maintenanceIds = new Set<string>();
    const work: Active = { automatic, controller, promise: Promise.resolve(), completedRunIds, maintenanceIds };
    this.active.set(config.agentId, work);
    const releaseSleepAssertion = this.sleepInhibitor.acquire();

    let resolveWork!: (value: unknown) => void;
    let rejectWork!: (error: unknown) => void;
    work.promise = new Promise<unknown>((resolve, reject) => {
      resolveWork = resolve;
      rejectWork = reject;
    });

    let settled = false;
    let forceSettling = false;
    let watchdogTimer: ReturnType<typeof setTimeout> | undefined;
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    const clearTimers = () => {
      if (watchdogTimer !== undefined) { clearTimeout(watchdogTimer); watchdogTimer = undefined; }
      if (forceTimer !== undefined) { clearTimeout(forceTimer); forceTimer = undefined; }
    };
    const releaseLocks = () => {
      releaseSleepAssertion();
      // Only clear our own entry so a late-settling timed-out run cannot evict a newer Dreaming run.
      if (this.active.get(config.agentId) === work) this.active.delete(config.agentId);
      for (const id of maintenanceIds) this.maintenance.delete(id);
      maintenanceIds.clear();
      if (work.childWork?.maintenanceIds) {
        for (const id of work.childWork.maintenanceIds) this.maintenance.delete(id);
        work.childWork.maintenanceIds.clear();
      }
      if (work.handle) this.maintenance.delete(work.handle.agent.id);
      if (work.childWork?.handle) this.maintenance.delete(work.childWork.handle.agent.id);
    };
    const finish = (outcome: { ok: true; value: unknown } | { ok: false; error: unknown }) => {
      if (settled) return;
      settled = true;
      work.finalized = true;
      if (work.childWork) work.childWork.finalized = true;
      clearTimers();
      releaseLocks();
      if (outcome.ok) resolveWork(outcome.value);
      else rejectWork(outcome.error);
    };
    const forceSettle = async () => {
      if (settled || forceSettling) return;
      forceSettling = true;
      work.finalized = true;
      if (work.childWork) work.childWork.finalized = true;
      clearTimers();
      const timeoutErr = work.timeoutError ?? new Error(`${DREAMING_TIMEOUT_CODE}: Dreaming exceeded ${timeoutMs}ms total timeout`);
      const handle = work.handle;
      const childHandle = work.childWork?.handle;
      const rollbackUncommitted = work.rollbackUncommitted;
      work.rollbackUncommitted = undefined;
      work.handle = undefined;
      if (work.childWork) work.childWork.handle = undefined;
      if (rollbackUncommitted && !work.run?.receipts.some(receipt => receipt.saved)) {
        // Bound rollback before releasing locks so a timed-out consolidation leaves a clean repo without racing the next run.
        await awaitBounded(rollbackUncommitted(), abortGraceMs);
      }
      // Release in-flight locks before bounded persistence so busy/UpdateBarrier/proactive_nightly cannot stay wedged.
      releaseLocks();
      this.ctx.logger?.('nano-dreaming')?.warn?.(
        `Dreaming force-settled after timeout (agent=${config.agentId}, timeoutMs=${timeoutMs}): ${timeoutErr.message}`,
      );
      let result: unknown = {
        accepted: completedRunIds.length > 0,
        state: 'failed',
        runIds: [...completedRunIds],
        reason: timeoutErr.message,
      };
      if (!work.ownerFailureRecorded) {
        work.ownerFailureRecorded = true;
        await awaitBounded((async () => {
          const owner = await this.owner(config);
          owner.failures++;
          owner.retryAt = nextDreamingRetryAt(this.now(), owner.failures);
          await this.saveOwner(config.agentId, owner);
        })(), abortGraceMs);
      }
      const childAlreadyPublished = Boolean(work.childRunPublished || work.childWork?.runPublished);
      if (work.childRun && !childAlreadyPublished) {
        work.childRunPublished = true;
        if (work.childWork) work.childWork.runPublished = true;
        work.childRun.state = 'failed';
        work.childRun.error = timeoutErr.message;
        work.childRun.endedAt = this.now();
        work.childRun.summary = this.summary(work.childRun);
        await awaitBounded(this.saveRun(work.childRun, false), abortGraceMs);
        await this.publish(work.childRun, childHandle, abortGraceMs);
      }
      if (work.run) {
        if (!work.runPublished) {
          work.runPublished = true;
          work.run.state = work.run.receipts.some(receipt => receipt.saved) ? 'partial' : 'failed';
          work.run.error = timeoutErr.message;
          work.run.endedAt = this.now();
          work.run.summary = this.summary(work.run);
          await awaitBounded(this.saveRun(work.run, false), abortGraceMs);
          await this.publish(work.run, handle, abortGraceMs);
        } else {
          this.options.notify();
        }
        result = {
          accepted: true,
          runId: work.run.id,
          state: work.run.state,
          reason: DREAMING_TIMEOUT_CODE,
          summary: work.run.summary,
        };
      } else {
        this.options.notify();
      }
      if (childHandle) void Promise.resolve().then(() => childHandle.dispose()).catch(() => {});
      if (handle) void Promise.resolve().then(() => handle.dispose()).catch(() => {});
      finish({ ok: true, value: result });
    };

    watchdogTimer = setTimeout(() => {
      if (settled) return;
      work.timedOut = true;
      work.timeoutError = new Error(`${DREAMING_TIMEOUT_CODE}: Dreaming exceeded ${timeoutMs}ms total timeout`);
      this.ctx.logger?.('nano-dreaming')?.warn?.(
        `${DREAMING_TIMEOUT_CODE}: Dreaming exceeded total timeout (agent=${config.agentId}, timeoutMs=${timeoutMs}); aborting.`,
      );
      controller.abort(work.timeoutError);
      forceTimer = setTimeout(() => { void forceSettle(); }, forceDelayMs);
      forceTimer.unref?.();
    }, timeoutMs);
    watchdogTimer.unref?.();

    this.execute(parent, config, work, importLegacy, abortGraceMs).then(
      value => { if (!forceSettling && !work.finalized) finish({ ok: true, value }); },
      error => { if (!forceSettling && !work.finalized) finish({ ok: false, error }); },
    );
    return work.promise;
  }

  private async execute(parent: Agent, config: AgentConfiguration, work: Active, importLegacy: boolean, abortGraceMs = DEFAULT_DREAMING_ABORT_GRACE_MS): Promise<unknown> {
    const owner=await this.owner(config);const library=await this.documents.forConfig(config);const signal=work.controller.signal;
    if(work.finalized)return;
    const attemptNow=this.now();
    if(config.knowledge?.dreaming?.intervalMs===undefined&&owner.lastAttempt!==undefined){
      const tz=this.effectiveTimeZone();
      const anchorHour=config.knowledge?.dreaming?.nightlyHour??DEFAULT_DREAMING_SCHEDULE.nightlyHour;
      if(cycleSlotKey(owner.lastAttempt,tz,anchorHour)<cycleSlotKey(attemptNow,tz,anchorHour)){
        owner.failures=0;
        delete owner.retryAt;
      }
    }
    owner.lastAttempt=attemptNow;await this.saveOwner(config.agentId,owner);
    const completed=work.completedRunIds??[];let run:DreamingRun|undefined;
    try{
      let pendingTaskPool=await this.refreshSources(parent,config,signal,true);
      const eligibility=await library.status();
      if(eligibility.sourcesPending)throw new Error('Source eligibility has not been refreshed.');
      const baselines=await this.sources.baseline(config.agentId);
      for(const [id,progress] of Object.entries(baselines))owner.streams[id]??=progress;
      owner.streams[parent.id]??={baseline:-1,cursor:-1};
      if(work.finalized)return;
      await this.saveOwner(config.agentId,owner);
      const target=await this.sources.freezeTarget(config.agentId,owner.streams,owner.activationAt,{generation:eligibility.generation});
      const cycleId=randomUUID();const limit=await dreamingInputLimit(this.ctx,config,signal);
      const budget=Math.min(limit,config.knowledge?.dreaming?.maxInputTokens??limit);
      let deferred:{batch:FrozenBatch;summaries:TaskSummary[]}|undefined;
      let importPending=importLegacy;
      while(true){
        if(work.finalized)return;
        signal.throwIfAborted();await assertDreamingSources(library,target.generation);
        const integratedTaskIds=new Set(owner.integratedTaskContextIds??[]);
        const options={maxInputTokens:budget,rotation:owner.rotation++,target,excludeTaskContextIds:integratedTaskIds};
        let batch=deferred ? {...deferred.batch,id:randomUUID(),units:[],text:'',inputTokens:0} : await this.sources.freeze(config.agentId,owner.streams,options);
        let readSignals=await this.readTaskSignals(parent,batch,signal);
        const batchTaskIds=new Set(readSignals.map(item=>item.messageId));
        pendingTaskPool=pendingTaskPool.filter(item=>!integratedTaskIds.has(item.messageId)&&!batchTaskIds.has(item.messageId));
        let selectedPending=deferred?[]:[...pendingTaskPool];
        let materials=deferred ? [] : await this.sources.children(config.agentId,target,batch,options);
        const baseConversations=[...(batch.conversations??[])];
        const baseCutoff=batch.cutoffs?.[parent.id]??target.roots[parent.id]?.time??0;
        const includeConversations=()=>{
          batch.conversations=[...new Set([
            ...baseConversations,
            ...materials.flatMap(material=>sourceConversations([...material.events,...material.inheritedEvents])),
            ...selectedPending.map(item=>item.conversationRef ?? item.conversationId),
          ])];
          if(selectedPending.length){
            batch.cutoffs??={};
            batch.cutoffs[parent.id]=Math.max(baseCutoff,owner.activationAt,...selectedPending.map(item=>item.timeMs));
          }else if(batch.cutoffs){
            batch.cutoffs[parent.id]=baseCutoff;
          }
        };
        includeConversations();
        const cache=(await this.domain).table('summaries');
        const pendingMaterial=materials.some(material=>owner.integrated[material.sessionId]!==material.sourceVersion);
        const check=(await library.repositoryIssues()).length>0;
        const hasProgress=batch.ranges.some(range=>range.through>range.start||range.continuation);
        if(!batch.units.length&&!selectedPending.length&&!pendingMaterial&&!deferred?.summaries.length&&!check&&!importPending){
          if(work.finalized)return;
          // Filtered system events can advance without a model; genuine blocked prefixes cannot.
          for(const range of batch.ranges)commitSourceRange(owner.streams[range.sessionId]!,range);
          await this.saveOwner(config.agentId,owner);
          if(work.finalized)return;
          const rootPending=Object.entries(target.roots).some(([id,cut])=>owner.streams[id]!.cursor<cut.through||owner.streams[id]!.continuation);
          if(target.blocked.length||batch.blocked.length&&(!hasProgress||rootPending))throw new Error(`Source ranges remain blocked: ${JSON.stringify([...target.blocked,...batch.blocked])}`);
          if(rootPending)throw new Error('No safe progress towards the frozen source boundary.');
          owner.failures=0;delete owner.retryAt;
          if(work.automatic){
            const finishedAt=this.now();
            owner.lastSuccessAutomatic=finishedAt;
            if(config.knowledge?.dreaming?.intervalMs===undefined){
              const slot=cycleSlotKey(finishedAt,this.effectiveTimeZone(),config.knowledge?.dreaming?.nightlyHour??DEFAULT_DREAMING_SCHEDULE.nightlyHour);
              owner.lastCompletedCycle=slot;
              owner.lastConsolidatedCycle=slot;
            }
          }
          await this.saveOwner(config.agentId,owner);
          return completed.length ? {accepted:true,state:'completed',runIds:completed} : {accepted:false,completed:false,reason:'no_eligible_increment'};
        }
        const hasContinuation = Object.values(owner.streams).some(progress => Boolean(progress.continuation))
          || batch.ranges.some(range => Boolean(range.continuation));
        const hasHumanTaskDecision =
          readSignals.some(item => item.human && !integratedTaskIds.has(item.messageId))
          || selectedPending.some(item => isHumanTaskRecord(item.text));
        const substantiveTokens = substantiveSourceTokens(batch.units);
        const deferral = shouldDeferLowVolumeCycle({
          settings: config.knowledge?.dreaming,
          state: owner,
          nowMs: this.now(),
          timeZone: this.effectiveTimeZone(),
          substantiveTokens,
          hasHumanTaskDecision,
          isInitialSeed: await isInitialSeedMemory(library),
          hasContinuation,
          hasRepoIssues: check,
          hasPendingChildMaterial: pendingMaterial || Boolean(deferred?.summaries.length),
          importPending,
          isAutomatic: work.automatic,
          completedInThisCycle: completed.length,
        });
        if (deferral.defer) {
          if (work.finalized) return;
          owner.failures = 0;
          delete owner.retryAt;
          owner.lastCompletedCycle = deferral.currentSlot;
          await this.saveOwner(config.agentId, owner);
          return {
            accepted: false,
            completed: false,
            reason: 'deferred_below_min_volume',
            substantiveTokens,
            minSourceTokens: deferral.minSourceTokens,
          };
        }
        run=this.newRun(parent,config,work,library,target,cycleId,batch,'consolidate');
        work.run=run;
        run.importLegacy=importPending;
        if(readSignals.length)run.readTaskSignals=readSignals;
        if(selectedPending.length)run.pendingTaskContext=selectedPending;
        await this.prepare(run,library);
        if(work.finalized)return;
        await this.saveRun(run);
        if(work.finalized)return;
        const current=run;
        const currentConfig=this.options.configOf(parent)??config;
        const parentPrompt=await assembleAgentPrompt(this.ctx,parent,work.controller.signal);
        if(work.finalized)return;
        const systemRole=renderPrompt({...parentPrompt,sections:parentPrompt.sections.filter(section=>
          ['nano-product-identity','nano-global-mode','nano-communication','nano-personal-agent'].includes(section.name))});
        const role=await this.readRole?.(currentConfig);
        if(work.finalized)return;
        const parentBinding=this.options.bindings.get(parent.id);
        const boundAdmin=!currentConfig.personal
          ? ((parentBinding as {ownerRef?:string}|undefined)?.ownerRef ?? parentBinding?.ownerId)
          : undefined;
        const includeRoleContent=currentConfig.mode==='global'||Boolean(role);
        const roleContext=[
          '<main_agent_background>',
          `<system_role>\n${systemRole}\n</system_role>`,
          ...(boundAdmin?[`<bound_administrator>${boundAdmin}</bound_administrator>`]:[]),
          ...(includeRoleContent?[`<role_content>\n${role || 'No confirmed role text is available in this batch.'}\n</role_content>`]:[]),
          '</main_agent_background>',
        ];
        const extractContext=boundAdmin
          ? ['<main_agent_background>', `<bound_administrator>${boundAdmin}</bound_administrator>`, '</main_agent_background>']
          : [];
        // Reuse the main Agent's current role definitions; freeze all background with this batch for budgeting and recovery.
        const render=()=>this.renderInput(current,library,owner,roleContext);
        let remaining:TaskSummary[]=[];
        await this.model(parent,config,work,current,library,owner,async capacity=>{
          // Fit the actual scope before fixing the child cutoff. No packing attempt calls the model.
          let materialBudget=budget;
          let input=await render();
          let measured=await capacity.measure(input);
          while(measured>capacity.limit){
            if(current.batch.units.length>0){
              const excess=measured-capacity.limit;
              materialBudget=Math.min(materialBudget-1,current.batch.inputTokens-excess-512);
              if(materialBudget<=0){
                if(!selectedPending.length)throw new Error('Dreaming fixed input leaves no capacity for source material.');
                current.batch={...current.batch,units:[],text:'',inputTokens:0,ranges:current.batch.ranges.map(r=>({...r,through:r.start,continuation:undefined}))};
              }else{
                const id=current.batch.id;
                current.batch=await this.sources.freeze(config.agentId,owner.streams,{...options,maxInputTokens:materialBudget});
                current.batch.id=id;
              }
              batch=current.batch;
              readSignals=await this.readTaskSignals(parent,batch,signal);
              current.readTaskSignals=readSignals;
              materials=await this.sources.children(config.agentId,target,batch,options);
            }else if(selectedPending.length>1){
              selectedPending=selectedPending.slice(0,Math.max(1,Math.floor(selectedPending.length/2)));
              current.pendingTaskContext=selectedPending;
            }else{
              throw new Error('Dreaming fixed input leaves no capacity for source material.');
            }
            includeConversations();
            input=await render();
            measured=await capacity.measure(input);
          }
          batch=current.batch;
          const summaries:TaskSummary[]=deferred?.summaries??[];
          if(!deferred){
            for(const material of materials){
              if(owner.integrated[material.sessionId]===material.sourceVersion)continue;
              const cached=cache.get(summaryKey(config.agentId,material.sessionId));
              if(cached?.sourceVersion===material.sourceVersion&&cached.generation===target.generation){
                if(memoryDigest(await readFile(cached.path,'utf8'))!==cached.hash)throw new Error('Task summary cache changed unexpectedly.');
                summaries.push(cached);
              }else{
                const childWork:Active={automatic:work.automatic,controller:work.controller,promise:Promise.resolve(),maintenanceIds:new Set()};
                const child=this.newRun(parent,config,childWork,library,target,cycleId,{...batch,id:randomUUID(),units:[],ranges:[],text:material.text},'extract');
                work.childWork=childWork;work.childRun=child;work.childRunPublished=false;
                try{summaries.push(await this.extract(parent,config,childWork,child,library,owner,material,extractContext,abortGraceMs));}
                catch(error){
                  if(work.finalized||childWork.finalized)throw error;
                  const childError=work.timedOut&&work.timeoutError?work.timeoutError:error;
                  child.state=signal.aborted&&!work.timedOut?'cancelled':'failed';child.error=String(childError);child.endedAt=this.now();child.summary=this.summary(child);
                  if(!childWork.runPublished&&!work.childRunPublished){
                    await this.saveRun(child, false);
                    if(work.finalized||childWork.finalized)throw childError;
                    await this.publish(child,childWork.handle,work.timedOut?abortGraceMs:undefined,work.timedOut?undefined:()=>this.disposeHandle(childWork));
                    childWork.runPublished=true;work.childRunPublished=true;
                  }
                  throw childError;
                }finally{await this.disposeHandle(childWork);work.childWork=undefined;work.childRun=undefined;}
              }
            }
          }
          let usedMaterial=batch.inputTokens;
          for(const summary of summaries){
            current.summaries.push(summary);
            const candidate=await render();
            const materialSize=usedMaterial+estimateInputTokens(await readFile(summary.path,'utf8'));
            if(materialSize<=budget&&await capacity.measure(candidate)<=capacity.limit){input=candidate;usedMaterial=materialSize;}
            else{current.summaries.pop();remaining.push(summary);}
          }
          if(remaining.length&&!batch.units.length&&!selectedPending.length&&!current.summaries.length)throw new Error('A task summary does not fit the available input capacity; it remains unintegrated.');
          return input;
        }, abortGraceMs);
        if(work.finalized)return;
        signal.throwIfAborted();await assertDreamingSources(library,run.generation);
        if(work.finalized)return;
        run.state='completed';run.endedAt=this.now();run.summary=this.summary(run);await this.saveRun(run, false);
        if(work.finalized)return;
        await this.commitProgress(run,owner);
        if(work.finalized)return;
        await this.publish(run,work.handle,undefined,()=>this.disposeHandle(work));
        work.runPublished=true;
        // A partial message's readable step is ahead of its committed cursor; retain both bounds.
        deferred=remaining.length?{batch:{...run.batch,historyThrough:Object.fromEntries(sourceDirectory(run,owner)
          .filter(source=>source.session_id===source.root_session_id).map(source=>[source.session_id,source.through]))},summaries:remaining}:undefined;
        completed.push(run.id);importPending=false;run=undefined;work.run=undefined;work.runPublished=false;
        await this.disposeHandle(work);
        await this.pruneDreamingDirectories([library.agentHome]).catch(() => {});
        // Re-enter even after the final root page: tasks may have later evidence inside this cycle's cut.
      }
    }catch(error){
      if(work.finalized)return;
      const failureError=work.timedOut&&work.timeoutError?work.timeoutError:error;
      if(!work.ownerFailureRecorded){
        work.ownerFailureRecorded=true;
        owner.failures++;owner.retryAt=nextDreamingRetryAt(this.now(), owner.failures);await this.saveOwner(config.agentId,owner);
      }
      if(work.finalized)return;
      if(!run){
        const cancelledByCaller = signal.aborted && !work.timedOut;
        if (!cancelledByCaller) {
          const failedId = randomUUID();
          const nowMs = this.now();
          const emptyBatch: FrozenBatch = { id: failedId, units: [], ranges: [], filtered: 0, blocked: [], inputTokens: 0 };
          const emptyTarget: CycleTarget = { generation: 0, activationAt: owner.activationAt, roots: {}, children: {}, blocked: [] };
          const failedRun: DreamingRun = {
            id: failedId,
            agentId: config.agentId,
            rootSessionId: parent.id,
            childSessionId: `dreaming-${failedId}`,
            identityRecorded: false,
            stage: 'consolidate',
            cycleId: failedId,
            workVersion: 1,
            workMetrics: { tool_count: 0, model_request_state: 'none' },
            mode: work.automatic ? 'automatic' : 'manual',
            state: 'failed',
            at: nowMs,
            endedAt: nowMs,
            generation: 0,
            directory: join(library.agentHome, 'maintenance/dreaming', failedId),
            batch: emptyBatch,
            target: emptyTarget,
            summaries: [],
            receipts: [],
            error: String(failureError),
          };
          failedRun.summary = this.summary(failedRun);
          await this.saveRun(failedRun, false);
          if (!work.finalized) {
            await this.publish(failedRun);
          }
        }
        return {accepted:completed.length>0,state:'failed',runIds:completed,reason:String(failureError)};
      }
      run.state=run.receipts.some(receipt=>receipt.saved)?'partial':(signal.aborted&&!work.timedOut?'cancelled':'failed');
      if(run.stage==='consolidate'&&!work.timedOut){
        try{
          const {versions}=JSON.parse(await readFile(join(run.directory,'manifest.json'),'utf8'));
          run.receipts=(await library.observeBatch(versions,run.id)).receipts;
          if(run.receipts.some(receipt=>receipt.saved))run.state='partial';
        }catch{/* Keep the original failure when the actual repository cannot be observed. */}
      }
      if(work.finalized)return;
      run.error=String(failureError);run.endedAt=this.now();run.summary=this.summary(run);
      await this.saveRun(run, false);
      if(work.finalized)return;
      await this.publish(run,work.handle,work.timedOut?abortGraceMs:undefined,work.timedOut?undefined:()=>this.disposeHandle(work));
      work.runPublished=true;
      return {accepted:true,runId:run.id,state:run.state,...(work.timedOut?{reason:DREAMING_TIMEOUT_CODE}:{}),summary:run.summary};
    }finally{await this.disposeHandle(work);}
  }
  private newRun(parent:Agent,config:AgentConfiguration,work:Active,library:MemoryDocuments,target:CycleTarget,cycleId:string,batch:FrozenBatch,stage:DreamingRun['stage']):DreamingRun{
    return {id:batch.id,agentId:config.agentId,rootSessionId:parent.id,mode:work.automatic?'automatic':'manual',stage,cycleId,workVersion:1,
      state:'prepared',at:this.now(),generation:target.generation,directory:join(library.agentHome,'maintenance/dreaming',batch.id),
      target,batch,summaries:[],receipts:[]};
  }
  private async extract(parent:Agent,config:AgentConfiguration,work:Active,run:DreamingRun,library:MemoryDocuments,owner:DreamingOwner,material:ChildMaterial,roleContext:string[]=[],abortGraceMs=DEFAULT_DREAMING_ABORT_GRACE_MS):Promise<TaskSummary>{
    if(work.finalized||work.controller.signal.aborted)work.controller.signal.throwIfAborted();
    if(work.finalized)throw new Error(`${DREAMING_TIMEOUT_CODE}: Dreaming finalized before extraction`);
    await this.prepare(run,library);
    if(work.finalized)throw new Error(`${DREAMING_TIMEOUT_CODE}: Dreaming finalized before extraction`);
    await this.saveRun(run);
    const result=await this.model(parent,config,work,run,library,owner,async capacity=>{
      let budget=Math.min(capacity.limit,config.knowledge?.dreaming?.maxInputTokens??capacity.limit);
      let input=await this.renderInput(run,library,owner,roleContext);
      while(await capacity.measure(input)>capacity.limit){
        budget-=await capacity.measure(input)-capacity.limit+512;
        if(budget<=0)throw new Error('Task extraction fixed input exceeds its model capacity.');
        run.batch.text=selectChildMaterial(material,budget).text;
        input=await this.renderInput(run,library,owner,roleContext);
      }
      return input;
    },abortGraceMs);
    if(work.finalized||work.controller.signal.aborted)work.controller.signal.throwIfAborted();
    if(!result)throw new Error('Task extraction produced no completed result.');
    await assertDreamingSources(library,run.generation);
    if(work.finalized||work.controller.signal.aborted)throw new Error(`${DREAMING_TIMEOUT_CODE}: Dreaming finalized before extraction commit`);
    const path=join(library.agentHome,'maintenance/task-summaries',`${key(material.sessionId)}.md`);
    await mkdir(join(path,'..'),{recursive:true,mode:0o700});
    const text=result.rollout_summary;
    await atomicWrite(path,text);await chmod(path,0o600);
    if(work.finalized||work.controller.signal.aborted)throw new Error(`${DREAMING_TIMEOUT_CODE}: Dreaming finalized before extraction commit`);
    const summary:TaskSummary={agentId:config.agentId,sessionId:material.sessionId,rootSessionId:material.rootSessionId,baseline:material.baseline,through:material.through,
      sourceVersion:material.sourceVersion,generation:run.generation,path,hash:memoryDigest(text),noSignal:!text,extractionRunId:run.id,slug:result.rollout_slug};
    await (await this.domain).table('summaries').put(summaryKey(config.agentId,material.sessionId),summary);
    if(work.finalized||work.controller.signal.aborted)throw new Error(`${DREAMING_TIMEOUT_CODE}: Dreaming finalized before extraction commit`);
    run.summaries=[summary];run.state='completed';run.endedAt=this.now();run.summary=this.summary(run);
    await this.saveRun(run, false);
    if(work.finalized)throw new Error(`${DREAMING_TIMEOUT_CODE}: Dreaming finalized before extraction publish`);
    await this.publish(run,work.handle,undefined,()=>this.disposeHandle(work));
    work.runPublished=true;
    await this.disposeHandle(work);
    return summary;
  }
  private async prepare(run:DreamingRun,library:MemoryDocuments):Promise<void>{
    // Extraction runs never mutate formal memory or need a Git baseline manifest.
    if(run.stage==='extract') return;
    await mkdir(run.directory,{recursive:true,mode:0o700});await chmod(run.directory,0o700);
    const versions=await library.versions();
    const start=await library.batchStart();
    const legacy=run.importLegacy?await this.importFiles(run,library):[];
    if(run.importLegacy&&!legacy.length)throw new Error('No registered Markdown legacy backup is available for this owner.');
    await writeFile(join(run.directory,'manifest.json'),JSON.stringify({versions,legacy,start}),{mode:0o600});
  }
  private async renderInput(run:DreamingRun,library:MemoryDocuments,owner:DreamingOwner,roleContext:string[]=[]):Promise<string>{
    const inputs=[...roleContext];
    if(run.stage==='extract')inputs.push('# Task extraction',run.batch.text??'');
    else{
      inputs.push('# Batch materials (evidence included below)');
      const integrated = new Set(owner.integratedTaskContextIds);
      const repeated = run.readTaskSignals?.filter(item=>integrated.has(item.messageId)).map(item=>item.ref??item.messageId.slice(0,8));
      if (repeated?.length) inputs.push('Task decisions already consolidated (message refs): '+JSON.stringify([...new Set(repeated)])+
        '. Later reads are part of the trajectory only. Do not count these decisions again or infer new feedback.');
      for(const material of renderSessionMaterials(run.batch.units))inputs.push(`## Main Agent trajectory\n${material.text}`);
      if(run.pendingTaskContext?.length){
        const renderedPending=run.pendingTaskContext.map(item=>[
          `[task context] · ${item.timeMs>0?new Date(item.timeMs).toISOString():'unknown-time'}`,
          `messageId: ${item.messageId}`,
          `conversationId: ${item.conversationRef ?? item.conversationId}`,
          item.text,
        ].join('\n')).join('\n\n');
        inputs.push(`## Unconsumed task context updates\n${renderedPending}`);
      }
      for(const summary of run.summaries){
        const text=await readFile(summary.path,'utf8');if(memoryDigest(text)!==summary.hash)throw new Error('Task summary changed before snapshot.');
        inputs.push(`## ${summary.noSignal?'Subagent trajectory summary with no signal; old summary retired':owner.integrated[summary.sessionId]?'Updated subagent trajectory summary; replaces the same source':'New subagent trajectory summary'}\nSource session_id: ${summary.sessionId}\n\n${text}`);
      }
      const entryIssue=await library.entryIssue();
      const entry=entryIssue?undefined:(await library.context()).entry;
      inputs.push(`Contents of ${join(library.root,'MEMORY.md')} — current key memory:\n<memory_content>\n${entryIssue?`${entryIssue}. Restore a concise regular file from the current pages and this batch before completing.`:entry??'Read the complete entry at this path.'}\n</memory_content>`);
      if(library.role==='personal' || library.role==='global_expert'){
        const signalsPath=join(library.root,'knowledge/proactivity-signals.md');
        const signalsBody=await lstat(signalsPath).then(
          info=>info.isFile()?readFile(signalsPath,'utf8'):undefined,
          error=>(error as NodeJS.ErrnoException).code==='ENOENT'?undefined:Promise.reject(error),
        );
        if(signalsBody!==undefined){
          inputs.push(`Contents of ${signalsPath} — background single-signal observation pool (Dreaming-only; never link from MEMORY.md):\n<proactivity_signals>\n${signalsBody||'(empty)'}\n</proactivity_signals>`);
        }
        const policyPath=join(library.root,'knowledge/proactivity-policy.md');
        const policyInfo=await lstat(policyPath).catch(error=>
          (error as NodeJS.ErrnoException).code==='ENOENT'?undefined:Promise.reject(error));
        if(policyInfo?.isFile()&&sameCanonicalPath(await realpath(policyPath).catch(()=>''),policyPath)){
          const policyBody=await readFile(policyPath,'utf8');
          if(policyBody.length<=proactivityPolicyLimit){
            inputs.push(`Contents of ${policyPath} — current confirmed proactive playbook (<= ${proactivityPolicyLimit} UTF-16 code units):\n<proactivity_policy>\n${policyBody||'(empty)'}\n</proactivity_policy>`);
          }else{
            inputs.push(`Notice for ${policyPath}: file currently has ${policyBody.length} UTF-16 code units (limit ${proactivityPolicyLimit}); read and condense it within ${proactivityPolicyLimit} UTF-16 code units if updating proactive policy.`);
          }
        }
      }
    }
    if(run.importLegacy){
      const {legacy}=JSON.parse(await readFile(join(run.directory,'manifest.json'),'utf8'));
      inputs.push(`# Requested legacy import\nRead these verified backup files as old evidence, compare current memory and preserve scope: ${JSON.stringify(legacy)}`);
    }
    return inputs.join('\n\n');
  }
  private async importFiles(run:DreamingRun,library:MemoryDocuments):Promise<string[]>{
    const result:string[]=[];
    const entries=await readdir(library.backupRoot,{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
    for(const entry of entries){
      if(!entry.isDirectory())continue;
      const root=join(library.backupRoot,entry.name);
      const manifest=JSON.parse(await readFile(join(root,'manifest.json'),'utf8')) as {agentId:string;workspace:string;files:Record<string,{kind:string;sha256?:string}>};
      if(manifest.agentId!==run.agentId||manifest.workspace!==library.workspace)continue;
      for(const [path,info] of Object.entries(manifest.files)){
        if(info.kind!=='file'||!path.endsWith('.md')||path.split(/[\\/]/).some(part=>part==='..'||part.startsWith('.')))continue;
        const content=await readFile(join(root,'memory',path),'utf8');if(memoryDigest(content)!==info.sha256)throw new Error('Legacy backup differs from its registered manifest.');
        const target=join(run.directory,'legacy',entry.name,path);await mkdir(join(target,'..'),{recursive:true,mode:0o700});await writeFile(target,content,{mode:0o600});result.push(target);
      }
    }
    return result;
  }
  private model(parent:Agent,config:AgentConfiguration,work:Active,run:DreamingRun,library:MemoryDocuments,owner:DreamingOwner,input:DreamingInput,abortGraceMs=DEFAULT_DREAMING_ABORT_GRACE_MS){
    if(work.finalized||work.controller.signal.aborted){
      work.controller.signal.throwIfAborted();
      return Promise.reject(new Error(`${DREAMING_TIMEOUT_CODE}: Dreaming already finalized`));
    }
    const maintenanceId=`dreaming-${run.id}`;
    this.maintenance.add(maintenanceId);
    work.maintenanceIds?.add(maintenanceId);
    return library.status()
      .then(status=>{
        if(work.finalized||work.controller.signal.aborted){
          work.controller.signal.throwIfAborted();
          throw new Error(`${DREAMING_TIMEOUT_CODE}: Dreaming already finalized`);
        }
        return runDreamingAgent(this.ctx,{parent,config,signal:work.controller.signal,run,owner,library,input,sources:this.sources,
          // Maintenance has no Nano preset and keeps its own route across chat overrides and fallback.
          reasoningEffort:this.options.nativeEffort(config),
          conversations:()=>[...new Set(status.sources?.allowed??run.batch.conversations??[])].filter(id=>!status.sources?.excluded.includes(id)),
          save:()=>this.saveRun(run),opened:handle=>{work.handle=handle;},
          verifyCurrent:()=>this.verifyCurrent(parent,config,work,run,library),
          abortGraceMs,
          isFinalized:()=>Boolean(work.finalized),
          registerRollback:fn=>{work.rollbackUncommitted=fn;}});
      })
      .finally(()=>{
        if(work.finalized||!work.handle){
          this.maintenance.delete(maintenanceId);
          work.maintenanceIds?.delete(maintenanceId);
        }
      });
  }
  private async verifyCurrent(parent:Agent,config:AgentConfiguration,work:Active,run:DreamingRun,library:MemoryDocuments){
    const signal=work.controller.signal;
    await this.refreshSources(parent,config,signal);await assertDreamingSources(library,run.generation);
    signal.throwIfAborted();const current=this.configuration(config.agentId);
    if(this.options.held?.(config.agentId)||current?.knowledge?.memoryMode==='legacy'||work.automatic&&current?.features?.dreaming===false)throw new Error('Maintenance disabled before completion.');
  }
  private async commitProgress(run:DreamingRun,owner:DreamingOwner){
    for(const range of run.batch.ranges)if(owner.streams[range.sessionId])commitSourceRange(owner.streams[range.sessionId]!,range);
    for(const summary of run.summaries)owner.integrated[summary.sessionId]=summary.sourceVersion;
    if(run.pendingTaskContext?.length || run.readTaskSignals?.length){
      const merged=[...(owner.integratedTaskContextIds??[]),...(run.readTaskSignals??[]).map(item=>item.messageId),...(run.pendingTaskContext??[]).map(item=>item.messageId)];
      owner.integratedTaskContextIds=[...new Set(merged)].slice(-512);
    }
    const anchorHour=this.configuration(run.agentId)?.knowledge?.dreaming?.nightlyHour??DEFAULT_DREAMING_SCHEDULE.nightlyHour;
    owner.lastConsolidatedCycle=cycleSlotKey(run.endedAt??this.now(),this.effectiveTimeZone(),anchorHour);
    await this.saveOwner(run.agentId,owner);
  }
  private async disposeHandle(work:Active){
    if(work.handle){
      const handle=work.handle;
      work.handle=undefined;
      this.maintenance.delete(handle.agent.id);
      work.maintenanceIds?.delete(handle.agent.id);
      await handle.dispose();
    }
  }
  private summary(run:DreamingRun):string{
    if(run.stage==='extract')return `任务经历提炼 ${run.state}；${run.state==='completed'?(run.summaries[0]?.noSignal?'无值得保留的新信号，旧摘要退役':'已保存任务复盘，尚未整合进正式记忆'):'未生成有效的新版本'}。${run.error??''}`;
    const saved=run.receipts.filter(receipt=>receipt.saved).length;const git=run.receipts.filter(receipt=>receipt.saved&&!receipt.versionRecorded).length;
    return `Dreaming ${run.state}: 本批交流${run.state==='completed'?'已整理':'未完成'}；使用 ${run.summaries.length} 份任务复盘；实际变更 ${saved} 页；${run.state==='completed'?'正式仓已提交且干净，本批成功进度已登记':'整理进度未推进'}。${git?`${git} 页内容已保存，Git 提交尚未确认。`:''}${run.batch.blocked.length?`另有 ${run.batch.blocked.length} 个源范围待处理。`:''}${run.error??''}`;
  }
  private async publish(
    run:DreamingRun,
    handle?:AgentHandle,
    flushTimeoutMs?:number,
    beforeNotify?:()=>Promise<void>,
  ){
    if(handle){
      const receiptId=`${run.id}:receipt`;
      const alreadyRecorded=handle.agent.session.snapshotEvents().some(event=>
        event.type==='user/message' && event.data.source.kind==='nano-system' && event.data.source.messageId===receiptId);
      if(!alreadyRecorded){
        handle.agent.session.append('user/message',createUserMessage({source:{kind:'nano-system',actorId:run.agentId,channel:'dreaming-receipt',messageId:receiptId},content:[{type:'text',text:`Host memory/Git receipt (authoritative outcome): ${run.summary}`}]}),{surfaceOp:'append'});
      }
      const flushPromise=this.ctx.sessions.flush(handle.agent.session);
      if(flushTimeoutMs!==undefined) await awaitBounded(flushPromise,flushTimeoutMs);
      else await flushPromise;
    }
    if(run.childSessionId && run.identityRecorded !== false){
      const finishPromise=this.ctx.nanoTrajectoryRuns.finishMaintenance(run.id,run.state==='completed'?'completed':run.state==='cancelled'?'cancelled':'failed');
      if(flushTimeoutMs!==undefined) await awaitBounded(finishPromise,flushTimeoutMs);
      else await finishPromise;
    }
    if(beforeNotify){
      // Flush and dispose the live handle before notifying waiters so concurrent Work readers observe cold persistence cleanly.
      const disposePromise=beforeNotify();
      if(flushTimeoutMs!==undefined) await awaitBounded(disposePromise,flushTimeoutMs);
      else await disposePromise;
    }
    this.options.notify();
  }
  /** Return persisted Dreaming reviews with their stage title for Work. */
  async reviews() {
    return [...(await this.domain).table('runs').entries()].map(([, run]) => ({
      id: run.id, agentId: run.agentId, rootSessionId: run.rootSessionId,
      ...(run.childSessionId ? { childSessionId: run.childSessionId } : {}),
      at: run.at, kind: 'dreaming' as const, title: dreamingStageTitles[run.stage], status: run.state,
      ...(run.workVersion === 1 ? {stage:run.stage} : {}),
      ...(run.workMetrics ? {workMetrics:run.workMetrics} : {}),
      ...(run.summary !== undefined ? { summary: run.summary } : {}),
      ...(run.endedAt !== undefined ? { endedAt: run.endedAt } : {}),
    }));
  }
  /** Resolve trusted maintenance lineage for a Dreaming child without exposing it in subagent catalogs.
   *
   * Args:
   *   rootSessionId: Authorized root session claiming ownership.
   *   childSessionId: Candidate `dreaming-<runId>` child session identity.
   * Returns:
   *   Metadata for the matching persisted run, or `undefined` when unowned or absent.
   */
  async maintenanceChild(rootSessionId: string, childSessionId: string): Promise<{
    id: SessionId;
    parentId: SessionId;
    label: string;
    activity: 'running' | 'inactive';
    prelaunchFailed?: boolean;
  } | undefined> {
    if (!childSessionId.startsWith('dreaming-')) return undefined;
    const runId = childSessionId.slice('dreaming-'.length);
    if (!runId) return undefined;
    const run = (await this.domain).table('runs').get(runId);
    if (!run || run.childSessionId !== childSessionId || run.rootSessionId !== rootSessionId) return undefined;
    const live = this.ctx.sessions.get(SessionId(childSessionId));
    const prelaunchFailed = run.identityRecorded === false && run.state === 'failed';
    return {
      id: SessionId(childSessionId),
      parentId: SessionId(rootSessionId),
      label: dreamingStageTitles[run.stage] ?? 'Dreaming · 自动整理记忆',
      activity: live ? 'running' : 'inactive',
      ...(prelaunchFailed ? { prelaunchFailed: true } : {}),
    };
  }
  /** Report both source streams without making a model call or consuming any progress. */
  async status(agentId:string){
    const config=this.configuration(agentId);if(!config)return undefined;const owner=await this.owner(config);
    const library=await this.documents.forConfig(config);
    const policy=await library.status();
    if(policy.sourcesPending)return {active:this.active.has(agentId),backlog:{state:'source_eligibility_pending',scope:'unavailable'}};
    let limit:number;
    try{limit=await dreamingInputLimit(this.ctx,config);}
    catch(error){return {active:this.active.has(agentId),backlog:{state:'model_capacity_unavailable',scope:'unavailable',reason:String(error)}};}
    const target=await this.sources.freezeTarget(agentId,owner.streams,owner.activationAt,{generation:policy.generation});
    const options={maxInputTokens:Math.min(limit,config.knowledge?.dreaming?.maxInputTokens??limit),rotation:owner.rotation,target,excludeTaskContextIds:new Set(owner.integratedTaskContextIds??[])};
    const batch=await this.sources.freeze(agentId,owner.streams,options);
    const materials=await this.sources.children(agentId,target,{...batch,ranges:[],cutoffs:{}},options);
    const summaries=(await this.domain).table('summaries');
    const children=materials.map(material=>{const cached=summaries.get(summaryKey(agentId,material.sessionId));return {sessionId:material.sessionId,
      state:cached?.sourceVersion!==material.sourceVersion||cached.generation!==policy.generation?'pending_extraction':owner.integrated[material.sessionId]!==material.sourceVersion?'pending_integration':'integrated'};});
    const pending=batch.units.length>0||children.some(child=>child.state!=='integrated')||(await library.repositoryIssues()).length>0;
    const blocked=[...target.blocked,...batch.blocked];
    return {active:this.active.has(agentId),backlog:{state:pending?'pending':blocked.length?'blocked':'no_eligible_increment',scope:'frozen_sources',
      global:{pending:batch.units.length>0,units:batch.units.length},children,blocked},reviews:(await this.reviews()).filter(run=>run.agentId===agentId).map(({status,summary,at,endedAt})=>({status,summary,at,endedAt}))};
  }
  /** Canonicalize a path for cross-symlink and Windows case-insensitive comparisons, even when the leaf is ENOENT. */
  private async canonicalDirKey(path: string): Promise<string> {
    const abs = resolve(path);
    let current = abs;
    const missingSegments: string[] = [];
    while (true) {
      try {
        const real = await realpath(current);
        const full = missingSegments.length ? join(real, ...missingSegments.reverse()) : real;
        return process.platform === 'win32' ? full.toLowerCase() : full;
      } catch {
        const parent = dirname(current);
        if (parent === current) {
          return process.platform === 'win32' ? abs.toLowerCase() : abs;
        }
        missingSegments.push(basename(current));
        current = parent;
      }
    }
  }
  private async collectKeepDreamingDirs(
    domain: Awaited<Dreaming['domain']>,
    nowMs: number,
    retired: (agentId: string) => boolean,
  ): Promise<Set<string>> {
    const keepDirs = new Set<string>();
    for (const [, run] of domain.table('runs').entries()) {
      if (!run.directory) continue;
      const isRetired = retired(run.agentId);
      const expired =
        !isRetired &&
        run.endedAt !== undefined &&
        nowMs - run.endedAt > DREAMING_RUN_DIR_RETENTION_MS &&
        TERMINAL_DREAMING_STATES.has(run.state);
      if (!expired) {
        keepDirs.add(await this.canonicalDirKey(run.directory));
      }
    }
    for (const active of this.active.values()) {
      if (active.run?.directory) keepDirs.add(await this.canonicalDirKey(active.run.directory));
      if (active.childRun?.directory) keepDirs.add(await this.canonicalDirKey(active.childRun.directory));
      if (active.childWork?.run?.directory) keepDirs.add(await this.canonicalDirKey(active.childWork.run.directory));
    }
    return keepDirs;
  }
  /** Remove expired (>7d terminal) run directories and orphaned entries under `maintenance/dreaming/`. */
  private async pruneDreamingDirectories(
    agentHomes: Iterable<string>,
    retired: (agentId: string) => boolean = () => false,
  ): Promise<void> {
    const domain = await this.domain;
    const nowMs = this.now();
    for (const [, run] of domain.table('runs').entries()) {
      if (retired(run.agentId)) continue;
      const expired =
        run.endedAt !== undefined &&
        nowMs - run.endedAt > DREAMING_RUN_DIR_RETENTION_MS &&
        TERMINAL_DREAMING_STATES.has(run.state);
      if (expired && run.directory) {
        await rm(run.directory, { recursive: true, force: true }).catch(() => {});
      }
    }
    const visitedRoots = new Set<string>();
    for (const agentHome of agentHomes) {
      if (!agentHome) continue;
      const dreamingRoot = join(agentHome, 'maintenance/dreaming');
      const dreamingRootKey = await this.canonicalDirKey(dreamingRoot);
      if (visitedRoots.has(dreamingRootKey)) continue;
      visitedRoots.add(dreamingRootKey);
      const entries = await readdir(dreamingRoot, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      if (!entries.length) continue;
      for (const entry of entries) {
        const entryPath = join(dreamingRoot, entry.name);
        const entryKey = await this.canonicalDirKey(entryPath);
        // Re-evaluate live active runs and persisted runs right before removal to avoid TOCTOU races with concurrent prepare().
        const liveKeepDirs = await this.collectKeepDreamingDirs(domain, this.now(), retired);
        if (!liveKeepDirs.has(entryKey)) {
          await rm(entryPath, { recursive: true, force: true }).catch(() => {});
        }
      }
    }
  }
  /** Keep actual saved files from interrupted runs; the next batch checks formal Git state. */
  async recover(retired: (agentId: string) => boolean = () => false){
    const domain=await this.domain;
    const agentHomes = new Set<string>();
    for (const config of new Set(this.options.configs.values())) {
      if (retired(config.agentId)) continue;
      const home = await this.resolveAgentHome(config).catch(() => undefined);
      if (home) agentHomes.add(home);
    }
    for(const [,run] of [...domain.table('runs').entries()].sort((a,b)=>a[1].at-b[1].at)){
      if (retired(run.agentId)) continue;
      if (run.directory && basename(dirname(run.directory)) === 'dreaming' && basename(dirname(dirname(run.directory))) === 'maintenance') {
        agentHomes.add(dirname(dirname(dirname(run.directory))));
      }
      if(run.childSessionId&&!run.identityRecorded)await this.repairIdentity(run);
      // Only the formal worktree is reused by a fresh batch after interruption.
      if(run.endedAt!==undefined&&this.now()-run.endedAt>DREAMING_RUN_DIR_RETENTION_MS&&TERMINAL_DREAMING_STATES.has(run.state)&&run.directory){
        await rm(run.directory,{recursive:true,force:true});
      }
      if(run.stage==='consolidate'&&run.state==='completed'){
        const owner=domain.table('owners').get(key(run.agentId));if(owner?.protocol===2)await this.commitProgress(run,owner);
      }else if(run.state==='prepared'||run.state==='running'||run.state==='applying'){
        run.error='Interrupted before completion; the next run checks the current formal Git repository.';
        const config=this.configuration(run.agentId);
        if(run.stage==='consolidate'&&config){
          try{
            const library=await this.documents.forConfig(config);
            const {versions}=JSON.parse(await readFile(join(run.directory,'manifest.json'),'utf8'));
            run.receipts=(await library.observeBatch(versions,run.id)).receipts;
          }catch(error){run.error+=` Actual file/Git outcome could not be observed: ${String(error)}`;}
        }
        run.state=run.receipts.some(receipt=>receipt.saved)?'partial':'failed';
        run.endedAt=this.now();
        run.summary=this.summary(run);await this.saveRun(run);
      }
    }
    await this.pruneDreamingDirectories(agentHomes, retired).catch(() => {});
  }
  /** Backfill pre-descriptor Dreaming logs once, without activating an Agent or rewriting history. */
  private async repairIdentity(run: DreamingRun) {
    const id = SessionId(run.childSessionId!);
    if (!await this.ctx.sessionPersistence.stat(id)) return;
    await using handle = await this.ctx.sessionPersistence.open(id, 'write');
    if (id !== `dreaming-${run.id}` || handle.header.origin !== 'subagent' || handle.header.parentSession !== run.rootSessionId || handle.inheritedEventCount !== 0) {
      throw new Error('Dreaming history identity does not match its recorded run.');
    }
    const { events } = await handle.read();
    if (!events.some(event => event.type === 'subagent/descriptor')) {
      // Append model-hidden metadata at today's time; retain every original event and sequence.
      const descriptor = snapshotSessionEvent({ type: 'subagent/descriptor', seq: SessionSeq(events.length), time: this.now(),
        data: { version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'one-shot', provider: 'native', label: dreamingStageTitles[run.stage] ?? 'Dreaming · 自动整理记忆' } satisfies OneShotSubagentDescriptorData });
      await handle.append([descriptor]); await handle.flush();
    }
    run.identityRecorded = true; await this.saveRun(run);
  }
  async configurationChanging(config: AgentConfiguration) {
    const active = this.active.get(config.agentId);
    if (active && (config.knowledge?.memoryMode === 'legacy' || active.automatic && config.features?.dreaming === false)) await this.stopAgent(config.agentId);
  }
  async stopAgent(agentId: string) { const active = this.active.get(agentId); active?.controller.abort(); if (active) await active.promise; }
  async stop() { this.stopped = true; for (const active of this.active.values()) active.controller.abort(); await Promise.allSettled([...this.active.values()].map(active => active.promise)); this.sleepInhibitor.dispose(); await (await this.domain).close(); }
}
