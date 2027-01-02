import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  DEFAULT_DREAMING_SCHEDULE,
  isCustomAcpWorkerRuntime,
  type AgentConfiguration,
  type ExternalCliMainRuntime,
  type ResolvedAcpWorkerLaunchConfig,
  type RuntimeWorkerDetail,
  type WorkUsage,
} from '@nano/product-contracts';
import type { CliProcess } from '../drivers/cli-process.js';
import {
  ACP_DREAMING_SESSION_NEW_MAX_RETRIES,
  ACP_DREAMING_SESSION_NEW_TIMEOUT_MS,
} from '../drivers/acp-driver-helpers.js';
import { openCliWorker, type CliEndState } from '../drivers/drivers.js';
import type { HostEventLedger, LedgerDreamingStateRecord } from '../ledger/event-ledger.js';
import type { DreamingReadTaskSignal, DreamingReferences, DreamingRequest, DreamingTaskReadRef } from '../ledger/dreaming-sources.js';
import { createNodeDocumentFileSystem } from './atomic-write.js';
import { consolidationPrompt, extractionPromptForRole } from './dreaming-prompts.js';
import {
  canonicalDreamingTimeZone,
  computeDreamingNightlyStatus,
  cycleSlotKey,
  DREAMING_MAX_INTEGRATED_TASK_IDS,
  evaluateDreamingTiming,
  isHumanTaskRecord,
  isInitialSeedMemory,
  nextDreamingRetryAt,
  shouldDeferLowVolumeCycle,
  type DreamingNightlyStatus,
} from './dreaming-schedule.js';
import {
  MemoryDocuments,
  proactivityPolicyLimit,
  type MemoryConsolidationRole,
} from './memory-documents.js';
import {
  buildCompactDreamingIndexPreview,
  DREAMING_INDEX_PREVIEW_LIMIT,
  MEMORY_INDEX_FILENAME,
} from './memory-index.js';
import { roleDocument, roleLimit } from './role-document.js';
import { createMacOsSleepInhibitor, type SleepInhibitor } from './sleep-inhibitor.js';

export const DEFAULT_CLI_DREAMING_TIMEOUT_MS = 60 * 60 * 1000;
const CLI_DREAMING_TIMEOUT_CODE = 'dreaming_timeout';
const DEFAULT_CLI_DREAMING_ABORT_GRACE_MS = 5_000;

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

export const PROACTIVITY_SIGNALS_REL = 'knowledge/proactivity-signals.md';
const PROACTIVITY_POLICY_REL = 'knowledge/proactivity-policy.md';

const HOST_MANAGED_INDEX_FILES = new Set([
  MEMORY_INDEX_FILENAME,
]);

const STAGE_COPY_EXCLUDED_FILES = new Set([
  PROACTIVITY_SIGNALS_REL,
  MEMORY_INDEX_FILENAME,
]);

export interface CliDreamingPendingTaskContext {
  messageId: string;
  conversationId: string;
  conversationRef?: string;
  timeMs: number;
  text: string;
}

export interface CliDreamingRunnerOptions {
  /** Retrieve current `AgentConfiguration` for `agentId`. */
  getConfig: (agentId: string) => AgentConfiguration | undefined;
  /** Runtime-owned state. The runner must not reopen or close the formal document owner. */
  getMemoryContext: (agentId: string) => Promise<{ ledger: HostEventLedger; documents: MemoryDocuments } | undefined>;
  references: DreamingReferences;
  /** Optional check: skip dreaming while agent is administratively disabled/recovering. */
  isAgentPaused?: (agentId: string) => boolean;
  /** Optional degraded/auth/rate-limit reason surfaced as a failed Work Dreaming run when backlog exists. */
  pausedReason?: (agentId: string) => string | undefined;
  /** Optional check: defer automatic dreaming while the agent has an active foreground turn or worker. */
  isForegroundBusy?: (agentId: string) => boolean;
  /** Optional latest real activity timestamp (in-memory + store) combined with persisted ledger history. */
  getLastActivityAt?: (agentId: string) => number | undefined;
  /** Optional effective owner IANA timezone provider (defaults to host timezone / UTC). */
  timeZone?: () => string;
  /** Optional host bridge refreshing PA source eligibility and prefetching unconsumed task context. */
  refreshSources?: (
    agentId: string,
    signal?: AbortSignal,
  ) => Promise<{ synchronized: boolean; pendingTaskContext?: CliDreamingPendingTaskContext[] }>;
  /** Optional host bridge resolving authoritative `{ messageId, ref, human }` for inbox/read_messages task reads. */
  queryTaskReadSignals?: (
    agentId: string,
    taskReads: DreamingTaskReadRef[],
    signal?: AbortSignal,
  ) => Promise<DreamingReadTaskSignal[]>;
  /** Optional executable overrides per CLI runtime (for tests). */
  executableOverrides?: Partial<Record<ExternalCliMainRuntime, string>>;
  /** Resolve custom ACP launch config for `acp:<slug>` main runtimes. */
  resolveAcpLaunch?: (runtime: ExternalCliMainRuntime) => ResolvedAcpWorkerLaunchConfig | undefined;
  /** Optional text redactor for custom ACP env/secret scrubbing. */
  redact?: (text: string) => string;
  /** Maximum consolidation repair turns when `MemoryDocuments.consolidationIssues()` reports problems (default 2). */
  maxRepairTurns?: number;
  /** Callback invoked when a Dreaming run starts or updates progress before terminal completion. */
  onDreamingProgress?: (agentId: string, review: Record<string, unknown>) => void;
  /** Callback invoked after a Dreaming run finishes (succeeded, 0-change, conflict, or failed). */
  onMemoryUpdated?: (
    agentId: string,
    facts: Record<string, unknown>[],
    review: Record<string, unknown>,
  ) => void;
  /** Resolve the authoritative bound root session UUID for Work/Knowledge review attribution. */
  resolveRootSessionId?: (agentId: string) => string | undefined;
  /** Optional clock provider. */
  now?: () => number;
  /** Maximum wall-clock duration for one Dreaming run before aborting and releasing busy locks (default 1 hour). */
  timeoutMs?: number;
  /** Optional grace window after timeout abort before force-releasing locks (default min(5s, max(50ms, timeoutMs))). */
  abortGraceMs?: number;
  /** Optional sleep inhibitor held while Dreaming runs are active (defaults to macOS caffeinate helper). */
  sleepInhibitor?: SleepInhibitor;
}

export interface CliDreamingRunResult {
  runId: string;
  agentId: string;
  status: 'completed' | 'skipped' | 'conflict' | 'failed';
  changedPaths: string[];
  repairTurnsUsed: number;
  more?: boolean;
  requestPending?: boolean;
  issues?: Array<{ path: string; reason: string }>;
  reason?: string;
}

function roleForConfig(cfg: AgentConfiguration): MemoryConsolidationRole {
  if (cfg.personal) return 'personal';
  return cfg.mode === 'global' ? 'global_expert' : 'single_thread_expert';
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function copyMemoryToStage(sourceMemoryDir: string, stageMemoryDir: string): void {
  mkdirSync(stageMemoryDir, { recursive: true });
  if (!existsSync(sourceMemoryDir)) return;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      const rel = relative(sourceMemoryDir, abs).replace(/\\/g, '/');
      if (rel === '.git' || rel.startsWith('.git/')) continue;
      if (STAGE_COPY_EXCLUDED_FILES.has(rel)) continue;
      const dest = join(stageMemoryDir, rel);
      if (entry.isDirectory()) {
        mkdirSync(dest, { recursive: true });
        walk(abs);
      } else if (entry.isFile()) {
        cpSync(abs, dest);
      }
    }
  };
  walk(sourceMemoryDir);
}

/** Move any legacy disk `knowledge/proactivity-signals.md` out of formal `memory/` into SQLite so foreground CLI cannot read it. */
export async function isolateDiskProactivitySignalsToLedger(
  formalDocs: MemoryDocuments,
  ledger: HostEventLedger,
  agentId: string,
  role: MemoryConsolidationRole,
  nowMs: number,
  generation?: number,
  signal?: AbortSignal,
): Promise<void> {
  const diskPath = join(formalDocs.agentHome, 'memory', PROACTIVITY_SIGNALS_REL);
  if (!existsSync(diskPath)) return;
  let diskContent = '';
  try {
    diskContent = readFileSync(diskPath, 'utf8');
  } catch {
    return;
  }
  const supportsProactive = role === 'personal' || role === 'global_expert';
  if (supportsProactive && diskContent.trim() && !ledger.getProactivitySignals(agentId)) {
    ledger.setProactivitySignals(agentId, diskContent, nowMs);
  }
  const versions = await formalDocs.versions();
  const normalizedHash = versions[PROACTIVITY_SIGNALS_REL] ?? versions[PROACTIVITY_SIGNALS_REL.replace(/\//g, '\\')] ?? null;
  if (normalizedHash) {
    await formalDocs.remove({
      operationId: `isolate-signals:${agentId}:${randomUUID().slice(0, 8)}`,
      path: PROACTIVITY_SIGNALS_REL,
      beforeHash: normalizedHash,
    }, generation, signal).catch(() => {});
  } else {
    rmSync(diskPath, { force: true });
  }
}

function listStageMarkdownFiles(stageMemoryDir: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(stageMemoryDir)) return out;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      const rel = relative(stageMemoryDir, abs).replace(/\\/g, '/');
      if (rel === '.git' || rel.startsWith('.git/')) continue;
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && rel.endsWith('.md')) {
        out.set(rel, readFileSync(abs, 'utf8'));
      }
    }
  };
  walk(stageMemoryDir);
  return out;
}

function extractTotalTokens(raw: number | WorkUsage | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : null;
  }
  const candidate = raw.total_tokens ?? raw.total;
  if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) {
    return Math.trunc(candidate);
  }
  const input = raw.cache_total_input_tokens ?? raw.prompt_tokens ?? raw.context_used;
  const output = raw.output ?? raw.completion_tokens;
  if (typeof input === 'number' && Number.isFinite(input) && input >= 0 && typeof output === 'number' && Number.isFinite(output) && output >= 0) {
    return Math.trunc(input + output);
  }
  return null;
}

function normalizeUsageRecord(raw: number | WorkUsage | null | undefined): Record<string, number> | undefined {
  const totalTokens = extractTotalTokens(raw);
  if (totalTokens === null || totalTokens <= 0) return undefined;
  if (typeof raw === 'number') {
    return { inputTokens: 0, outputTokens: 0, totalTokens };
  }
  const cacheRead = typeof raw?.cache_read_tokens === 'number' ? raw.cache_read_tokens : undefined;
  const totalInput = typeof raw?.cache_total_input_tokens === 'number'
    ? raw.cache_total_input_tokens
    : (typeof raw?.prompt_tokens === 'number'
        ? raw.prompt_tokens
        : (typeof raw?.context_used === 'number' ? raw.context_used : undefined));
  const inputTokens = totalInput !== undefined ? Math.max(0, totalInput - (cacheRead ?? 0)) : 0;
  const outputTokens = typeof raw?.output === 'number'
    ? raw.output
    : (typeof raw?.completion_tokens === 'number' ? raw.completion_tokens : 0);
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}),
  };
}

interface DreamingTurnRecorder {
  ledger: HostEventLedger;
  childSessionId: string;
  runId: string;
  agentId: string;
  turn: number;
  stage: 'extract' | 'consolidate' | 'repair';
  channel: string;
  initialModel: string;
  now: () => number;
  onToolCall: () => void;
}

async function runStatelessCliTurn(options: {
  runtime: ExternalCliMainRuntime;
  acpLaunch?: ResolvedAcpWorkerLaunchConfig;
  redact?: (text: string) => string;
  cwd: string;
  model?: string;
  reasoningEffort?: string;
  instructions: string;
  prompt: string;
  executableOverride?: string;
  signal?: AbortSignal;
  abortGraceMs?: number;
  isTimedOut?: () => boolean;
  isFinalized?: () => boolean;
  timeoutMessage?: () => string;
  stageProcesses: Set<CliProcess>;
  recorder: DreamingTurnRecorder;
}): Promise<{ state: CliEndState; text: string; observedModel?: string; totalTokens: number | null }> {
  const redact = (value: string) => (options.redact ? options.redact(value) : value);
  const { ledger, childSessionId, runId, agentId, turn, stage, channel, initialModel, now, onToolCall } = options.recorder;
  const abortGraceMs = positiveMs(options.abortGraceMs, DEFAULT_CLI_DREAMING_ABORT_GRACE_MS);
  const modelRunId = `${runId}:turn:${turn}`;
  let observedModel: string | undefined;
  let lastAssistantText: string | undefined;
  let detailUsage: WorkUsage | undefined;
  const seenNotices = new Set<string>();
  const startedAt = now();

  ledger.appendEvent(childSessionId, turn, 'request/context', { turn, model: initialModel }, startedAt);
  ledger.appendEvent(childSessionId, turn, 'turn/start', { turn, stage }, startedAt);
  ledger.appendEvent(
    childSessionId,
    turn,
    'user/message',
    {
      id: `${runId}:turn:${turn}:input`,
      source: { kind: 'nano-system', actorId: agentId, channel },
      content: [{ type: 'text', text: redact(options.prompt) }],
    },
    startedAt,
  );
  ledger.upsertModelRun(childSessionId, {
    id: modelRunId,
    sessionId: childSessionId,
    turn,
    state: 'running',
    attempts: [{ turn, route: { provider: options.runtime, model: initialModel } }],
  });

  const scopeId = (rawId: string) => `t${turn}:${rawId}`;
  const recordNotice = (id: string, rawText: string) => {
    if (options.isFinalized?.()) return;
    const clean = redact(rawText).trim();
    if (!clean) return;
    const key = id || clean;
    if (seenNotices.has(key)) return;
    seenNotices.add(key);
    const scopedId = id ? scopeId(id) : undefined;
    ledger.appendEvent(
      childSessionId,
      turn,
      'system/notice',
      { turn, ...(scopedId ? { id: scopedId } : {}), kind: 'dreaming_notice', message: clean, text: clean },
      now(),
    );
  };

  const done = Promise.withResolvers<{ state: CliEndState; text: string; usage?: number | WorkUsage | null }>();
  let worker: Awaited<ReturnType<typeof openCliWorker>> | undefined;
  let outcome: { state: CliEndState; text: string; usage?: number | WorkUsage | null };
  let abortGraceTimer: ReturnType<typeof setTimeout> | undefined;
  let openTimedOut = false;
  let spawned: CliProcess | undefined;

  const abortMessage = () => redact(
    options.isTimedOut?.()
      ? (options.timeoutMessage?.() ?? `${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`)
      : (options.signal?.reason instanceof Error
          ? options.signal.reason.message
          : typeof options.signal?.reason === 'string' && options.signal.reason
            ? options.signal.reason
            : 'Dreaming cancelled'),
  );
  const resolveAborted = () => {
    done.resolve({
      state: options.isTimedOut?.() ? 'failed' : 'interrupted',
      text: abortMessage(),
      usage: null,
    });
  };
  const onAbort = () => {
    if (worker) void worker.close().catch(() => {});
    if (abortGraceTimer !== undefined) return;
    abortGraceTimer = setTimeout(resolveAborted, abortGraceMs);
    abortGraceTimer.unref?.();
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    if (options.signal?.aborted) {
      outcome = {
        state: options.isTimedOut?.() ? 'failed' : 'interrupted',
        text: abortMessage(),
        usage: null,
      };
    } else {
      const openPromise = openCliWorker({
        // A handshake may still be pending when the watchdog releases the turn.
        onSpawn: proc => {
          spawned = proc;
          options.stageProcesses.add(proc);
        },
        runtime: options.runtime,
        acpLaunch: options.acpLaunch,
        redact: options.redact,
        cwd: options.cwd,
        model: options.model && options.model !== options.runtime ? options.model : undefined,
        reasoningEffort: options.reasoningEffort,
        instructions: options.instructions,
        prohibitNativeSubagents: true,
        disallowedTools: options.runtime === 'claude' ? ['Agent', 'Task'] : undefined,
        executableOverride: options.executableOverride,
        sessionNewTimeoutMs: ACP_DREAMING_SESSION_NEW_TIMEOUT_MS,
        sessionNewMaxRetries: ACP_DREAMING_SESSION_NEW_MAX_RETRIES,
        signal: options.signal,
        onPermission: async () => ({
          allow: false,
          reason: 'Sandbox Dreaming runs without escalated host permissions.',
        }),
        onReport: async (reportId, text) => {
          recordNotice(reportId, text);
        },
        onDetail: async (detailId, detail: RuntimeWorkerDetail) => {
          if (options.isFinalized?.()) return;
          const fact = detail.fact;
          if (fact.type === 'turn_started') {
            const model = (fact.payload as { model?: unknown }).model;
            if (typeof model === 'string' && model.trim()) observedModel = model.trim();
          } else if (fact.type === 'tool_start') {
            const p = fact.payload as { call_id?: string; tool_name?: string; arguments?: unknown };
            const rawCallId = typeof p.call_id === 'string' && p.call_id ? p.call_id : randomUUID();
            const callId = scopeId(rawCallId);
            const toolName = typeof p.tool_name === 'string' && p.tool_name ? p.tool_name : 'tool';
            const serializedArgs = typeof p.arguments === 'string'
              ? p.arguments
              : JSON.stringify(p.arguments ?? {});
            onToolCall();
            ledger.appendEvent(
              childSessionId,
              turn,
              'tool/call',
              { turn, callId, name: toolName, native: true, arguments: redact(serializedArgs) },
              now(),
            );
          } else if (fact.type === 'tool_end') {
            const p = fact.payload as {
              call_id?: string;
              is_error?: boolean;
              presentation?: { detail?: { content?: unknown }; summary?: string };
            };
            const rawCallId = typeof p.call_id === 'string' ? p.call_id : '';
            if (!rawCallId) return;
            const callId = scopeId(rawCallId);
            const rawOut = p.presentation?.detail?.content ?? p.presentation?.summary ?? '';
            const outText = redact(typeof rawOut === 'string' ? rawOut : JSON.stringify(rawOut ?? ''));
            ledger.appendEvent(
              childSessionId,
              turn,
              'tool/result',
              {
                turn,
                message: {
                  toolCallId: callId,
                  isError: Boolean(p.is_error),
                  content: [{ type: 'text', text: outText }],
                },
              },
              now(),
            );
          } else if (fact.type === 'message') {
            const p = fact.payload as {
              message_id?: string;
              role?: string;
              text?: string;
              reasoning_content?: string;
            };
            if (p.role === 'assistant') {
              const blocks: Array<{ type: string; text: string }> = [];
              if (typeof p.reasoning_content === 'string' && p.reasoning_content.trim()) {
                blocks.push({ type: 'reasoning', text: redact(p.reasoning_content) });
              }
              if (typeof p.text === 'string' && p.text.trim()) {
                const cleanText = redact(p.text);
                lastAssistantText = cleanText;
                blocks.push({ type: 'text', text: cleanText });
              }
              if (blocks.length > 0) {
                const rawMsgId = typeof p.message_id === 'string' && p.message_id ? p.message_id : randomUUID();
                ledger.appendEvent(
                  childSessionId,
                  turn,
                  'assistant/message',
                  {
                    turn,
                    message: {
                      id: scopeId(rawMsgId),
                      content: blocks,
                    },
                  },
                  now(),
                );
              }
            } else if (p.role === 'system' && typeof p.text === 'string') {
              recordNotice(typeof p.message_id === 'string' ? p.message_id : detailId, p.text);
            }
          } else if (fact.type === 'turn_end') {
            const p = fact.payload as { model?: unknown; usage?: WorkUsage };
            if (typeof p.model === 'string' && p.model.trim()) observedModel = p.model.trim();
            if (p.usage && typeof p.usage === 'object') detailUsage = p.usage;
          }
        },
        onEnd: async (_id, state, text, usage) => {
          done.resolve({ state, text: redact(text), usage });
        },
      });
      // Ensure a late-resolving worker spawned right around timeout abort is immediately closed.
      void openPromise.then(lateWorker => {
        if (openTimedOut) void lateWorker.close().catch(() => {});
      }, () => {});
      const opened = await Promise.race([
        openPromise.then(value => ({ kind: 'opened' as const, value })),
        done.promise.then(value => ({ kind: 'aborted' as const, value })),
      ]);
      if (opened.kind === 'aborted') {
        openTimedOut = true;
        outcome = opened.value;
      } else {
        worker = opened.value;
        if (options.signal?.aborted) {
          outcome = {
            state: options.isTimedOut?.() ? 'failed' : 'interrupted',
            text: abortMessage(),
            usage: null,
          };
        } else {
          await Promise.race([
            worker.send(options.prompt),
            done.promise,
          ]);
          outcome = await done.promise;
        }
      }
    }
  } catch (error) {
    const errText = redact(error instanceof Error ? error.message : String(error));
    outcome = { state: 'failed', text: errText, usage: null };
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    if (abortGraceTimer !== undefined) {
      clearTimeout(abortGraceTimer);
      abortGraceTimer = undefined;
    }
    if (worker) await awaitBounded(worker.close().then(() => {
      if (spawned) options.stageProcesses.delete(spawned);
    }), abortGraceMs);
  }
  if (options.isTimedOut?.()) {
    outcome = {
      state: 'failed',
      text: abortMessage(),
      usage: outcome.usage ?? null,
    };
  }

  const effectiveModel = observedModel || initialModel;
  const effectiveUsage = outcome.usage ?? detailUsage ?? null;
  const normalizedUsage = normalizeUsageRecord(effectiveUsage);
  const totalTokens = extractTotalTokens(effectiveUsage);
  if (options.isFinalized?.()) {
    return { state: outcome.state, text: outcome.text, observedModel, totalTokens };
  }
  const endedAt = now();

  if (outcome.state === 'completed') {
    const cleanText = outcome.text;
    if (cleanText.trim() && cleanText !== lastAssistantText) {
      ledger.appendEvent(
        childSessionId,
        turn,
        'assistant/message',
        {
          turn,
          ...(normalizedUsage ? { usage: normalizedUsage } : {}),
          message: {
            id: `${runId}:turn:${turn}:final`,
            content: [{ type: 'text', text: cleanText }],
            ...(normalizedUsage ? { usage: normalizedUsage } : {}),
          },
        },
        endedAt,
      );
    }
    ledger.appendEvent(childSessionId, turn, 'turn/end', { turn, reason: { kind: 'completed' } }, endedAt);
    ledger.upsertModelRun(childSessionId, {
      id: modelRunId,
      sessionId: childSessionId,
      turn,
      state: 'completed',
      terminal: { kind: 'completed' },
      attempts: [{
        turn,
        route: { provider: options.runtime, model: effectiveModel },
        ...(normalizedUsage ? { usage: normalizedUsage } : {}),
      }],
    });
  } else {
    const terminalKind = outcome.state === 'interrupted' ? 'cancelled' : 'error';
    ledger.appendEvent(
      childSessionId,
      turn,
      'turn/end',
      { turn, reason: { kind: terminalKind, message: outcome.text } },
      endedAt,
    );
    const errorCode = options.isTimedOut?.() ? CLI_DREAMING_TIMEOUT_CODE : outcome.state;
    ledger.upsertModelRun(childSessionId, {
      id: modelRunId,
      sessionId: childSessionId,
      turn,
      state: 'completed',
      terminal: { kind: terminalKind },
      attempts: [{
        turn,
        route: { provider: options.runtime, model: effectiveModel },
        error: { message: outcome.text, code: errorCode },
      }],
    });
  }

  return { state: outcome.state, text: outcome.text, observedModel, totalTokens };
}

/**
 * Sandbox 2-stage (`extract` -> `consolidate`) Dreaming runner for external CLI/ACP main agents.
 *
 * Isolation & correctness invariants:
 * - Shares scheduling, timezone anchoring, deferral, exponential backoff, and `proactive_nightly`
 *   gating with DSH via `dreaming-schedule.ts`, persisted in `cli-ledger.sqlite3` (`dreaming_state`).
 * - Stores `knowledge/proactivity-signals.md` in `cli-ledger.sqlite3` (never as a plaintext file
 *   under `<agentHome>/memory/`), materializing it ONLY inside the ephemeral sandbox stage for
 *   `personal` and `global_expert` roles and syncing updates/deletions back to SQLite.
 * - Validates staged edits via `MemoryDocuments.consolidationIssues()` with up to 2 repair turns.
 * - Checks optimistic concurrency against formal Git HEAD before atomically applying & committing.
 * - Refreshes `_index.md` via `MemoryDocuments.syncMemoryIndex()` and publishes failures/blocks
 *   (including pre-launch refresh/auth/source blocks) as durable Work Dreaming records.
 */
export class CliDreamingRunner {
  private readonly docFs = createNodeDocumentFileSystem();
  private readonly inFlight = new Map<string, Promise<CliDreamingRunResult>>();
  private readonly tickInFlight = new Map<string, Promise<CliDreamingRunResult>>();
  private readonly cleanups = new Map<string, Set<Promise<void>>>();
  private readonly activeControllers = new Set<AbortController>();
  private readonly sleepInhibitor: SleepInhibitor;
  private nowFn: () => number;

  constructor(private readonly options: CliDreamingRunnerOptions) {
    this.nowFn = options.now ?? (() => Date.now());
    this.sleepInhibitor = options.sleepInhibitor ?? createMacOsSleepInhibitor();
  }

  /** Abort in-flight Dreaming runs and immediately release the sleep inhibitor. */
  dispose(): void {
    for (const controller of this.activeControllers) {
      if (!controller.signal.aborted) {
        controller.abort(new Error('CliDreamingRunner disposed'));
      }
    }
    this.activeControllers.clear();
    this.sleepInhibitor.dispose();
  }

  /** Switch to a monotonic logical clock for isolated E2E runs. */
  useClock(now: () => number): void {
    this.nowFn = now;
  }

  /** Wait for the current receipt without holding up other agents on a slow process exit. */
  async whenSettled(agentId: string): Promise<void> {
    while (true) {
      const pendingTick = this.tickInFlight.get(agentId);
      if (pendingTick) {
        await pendingTick.catch(() => {});
        continue;
      }
      const active = this.inFlight.get(agentId);
      if (active) {
        await active.catch(() => {});
        continue;
      }
      return;
    }
  }

  /** Wait for the current run and outstanding process and directory cleanup for this agent. */
  async whenIdle(agentId: string): Promise<void> {
    await this.whenSettled(agentId);
    const pending = this.cleanups.get(agentId);
    if (!pending) return;
    const results = await Promise.allSettled(pending);
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  }

  /** True if any Dreaming run is currently executing for `agentId` (or globally if omitted). */
  busy(agentId?: string): boolean {
    if (agentId) return this.inFlight.has(agentId) || this.tickInFlight.has(agentId);
    return this.inFlight.size > 0 || this.tickInFlight.size > 0;
  }

  private effectiveTimeZone(): string {
    return canonicalDreamingTimeZone(this.options.timeZone?.());
  }

  private ensureState(
    ledger: HostEventLedger,
    agentId: string,
    cfg: AgentConfiguration,
    nowMs: number,
  ): LedgerDreamingStateRecord {
    const existing = ledger.getDreamingState(agentId);
    if (existing) {
      if (existing.lastCompletedCycle === undefined) {
        const tz = this.effectiveTimeZone();
        const anchorHour = cfg.knowledge?.dreaming?.nightlyHour ?? DEFAULT_DREAMING_SCHEDULE.nightlyHour;
        existing.lastCompletedCycle = cycleSlotKey(existing.lastSuccessAutomatic ?? existing.activationAt, tz, anchorHour);
        existing.lastConsolidatedCycle ??= existing.lastCompletedCycle;
        existing.updatedAt = nowMs;
        ledger.saveDreamingState(existing);
      }
      return existing;
    }
    const tz = this.effectiveTimeZone();
    const anchorHour = cfg.knowledge?.dreaming?.nightlyHour ?? DEFAULT_DREAMING_SCHEDULE.nightlyHour;
    const latestEvent = ledger.latestBusinessEventTime(agentId);
    const activationAt = latestEvent !== undefined && latestEvent < nowMs ? latestEvent : nowMs;
    const initialCycle = cycleSlotKey(activationAt, tz, anchorHour);
    const created: LedgerDreamingStateRecord = {
      agentId,
      activationAt,
      lastCompletedCycle: initialCycle,
      lastConsolidatedCycle: initialCycle,
      failures: 0,
      integratedTaskContextIds: [],
      proactivitySignalsMd: null,
      lastError: null,
      updatedAt: nowMs,
    };
    ledger.saveDreamingState(created);
    return created;
  }

  private effectiveLastActivityAt(
    ledger: HostEventLedger,
    agentId: string,
    state: LedgerDreamingStateRecord,
  ): number {
    return Math.max(
      this.options.getLastActivityAt?.(agentId) ?? 0,
      ledger.latestBusinessEventTime(agentId) ?? 0,
      state.activationAt,
    );
  }

  /** Report whether the current 03:00 nightly slot has completed, plus retry bounds for `proactive_nightly` gating. */
  async nightlyStatus(agentId: string, nowMs = this.nowFn()): Promise<DreamingNightlyStatus> {
    const tz = this.effectiveTimeZone();
    const cfg = this.options.getConfig(agentId);
    const enabled = Boolean(
      cfg
      && cfg.mainRuntime
      && cfg.mainRuntime !== 'dsh'
      && cfg.knowledge?.enabled !== false
      && cfg.knowledge?.memoryMode !== 'legacy'
      && cfg.features?.dreaming !== false,
    );
    if (!enabled || !cfg) {
      return computeDreamingNightlyStatus({
        enabled: false,
        active: false,
        settings: cfg?.knowledge?.dreaming,
        nowMs,
        timeZone: tz,
      });
    }
    const context = await this.options.getMemoryContext(agentId);
    if (!context) {
      return computeDreamingNightlyStatus({
        enabled: false,
        active: this.busy(agentId),
        settings: cfg.knowledge?.dreaming,
        nowMs,
        timeZone: tz,
      });
    }
    const state = this.ensureState(context.ledger, agentId, cfg, nowMs);
    return computeDreamingNightlyStatus({
      enabled: true,
      active: this.busy(agentId),
      settings: cfg.knowledge?.dreaming,
      state,
      nowMs,
      timeZone: tz,
    });
  }

  /** Report structured Dreaming status aligned with DSH `memory_maintenance(action="status")`. */
  async status(agentId: string, nowMs = this.nowFn()): Promise<Record<string, unknown>> {
    const cfg = this.options.getConfig(agentId);
    const automatic = cfg?.features?.dreaming !== false;
    const base = {
      status: this.busy(agentId) ? 'busy' : 'ready',
      agent_id: agentId,
      automatic,
    };
    if (!cfg || !cfg.mainRuntime || cfg.mainRuntime === 'dsh') return base;
    const context = await this.options.getMemoryContext(agentId);
    if (!context) return base;
    const { ledger, documents: formalDocs } = context;
    const state = this.ensureState(ledger, agentId, cfg, nowMs);
    const policy = await formalDocs.status();
    const paused = this.options.pausedReason?.(agentId);
    let backlogState: string;
    if (paused) {
      backlogState = 'blocked';
    } else if (cfg.personal && (policy.sourcesPending || !policy.sources)) {
      backlogState = 'source_eligibility_pending';
    } else {
      const integratedIds = new Set(state.integratedTaskContextIds);
      const preview = ledger.dreamingBatch(
        agentId,
        this.options.references,
        cfg.personal ? policy.sources : undefined,
        undefined,
        integratedIds,
      );
      const repoIssues = await formalDocs.repositoryIssues();
      const hasWork = preview.keys.length > 0 || repoIssues.length > 0;
      backlogState = hasWork ? 'pending' : (state.failures > 0 && state.lastError ? 'blocked' : 'no_eligible_increment');
    }
    return {
      ...base,
      maintenance: {
        active: this.busy(agentId),
        backlog: {
          state: backlogState,
          ...(paused ? { reason: paused } : state.lastError ? { reason: state.lastError } : {}),
        },
        failures: state.failures,
        ...(state.retryAt !== undefined ? { retry_at: state.retryAt } : {}),
        ...(state.lastCompletedCycle ? { last_completed_cycle: state.lastCompletedCycle } : {}),
        ...(state.lastConsolidatedCycle ? { last_consolidated_cycle: state.lastConsolidatedCycle } : {}),
        ...(state.lastError ? { last_error: state.lastError } : {}),
      },
    };
  }

  /** Evaluate unified schedule/quiet/busy gates and execute automatic multi-batch Dreaming when due. */
  async tick(agentId: string, nowMs = this.nowFn()): Promise<CliDreamingRunResult> {
    const skip = (reason: string): CliDreamingRunResult => ({
      runId: `skip-${randomUUID().slice(0, 8)}`,
      agentId,
      status: 'skipped',
      changedPaths: [],
      repairTurnsUsed: 0,
      reason,
    });
    if (this.busy(agentId)) return skip('busy');
    const task = this.tickInternal(agentId, nowMs, skip);
    this.tickInFlight.set(agentId, task);
    try {
      return await task;
    } finally {
      if (this.tickInFlight.get(agentId) === task) this.tickInFlight.delete(agentId);
    }
  }

  private async tickInternal(
    agentId: string,
    nowMs: number,
    skip: (reason: string) => CliDreamingRunResult,
  ): Promise<CliDreamingRunResult> {
    const cfg = this.options.getConfig(agentId);
    if (!cfg || !cfg.mainRuntime || cfg.mainRuntime === 'dsh') return skip('not_external_cli');
    if (cfg.knowledge?.enabled === false || cfg.knowledge?.memoryMode === 'legacy') return skip('document_memory_disabled');
    if (cfg.features?.dreaming === false) return skip('automatic_disabled');
    if (this.options.isAgentPaused?.(agentId)) return skip('agent_paused');
    if (this.inFlight.has(agentId)) return skip('busy');
    const context = await this.options.getMemoryContext(agentId);
    if (!context) return skip('agent_unavailable');
    const state = this.ensureState(context.ledger, agentId, cfg, nowMs);
    const tz = this.effectiveTimeZone();
    // Evaluate schedule dueAt first without querying lastActivityAt so non-due ticks stay O(1).
    const dueCheck = evaluateDreamingTiming({
      settings: cfg.knowledge?.dreaming,
      state,
      nowMs,
      timeZone: tz,
    });
    if (nowMs < dueCheck.dueAt) {
      if (!dueCheck.explicitInterval && state.lastCompletedCycle && state.lastCompletedCycle >= dueCheck.currentSlot) {
        return skip('already_ran_cycle');
      }
      return skip('not_due');
    }
    if (!dueCheck.explicitInterval) {
      const timing = evaluateDreamingTiming({
        settings: cfg.knowledge?.dreaming,
        state,
        lastActivityAt: this.effectiveLastActivityAt(context.ledger, agentId, state),
        nowMs,
        timeZone: tz,
      });
      if (nowMs < timing.quietAt) return skip('not_quiet');
    }
    if (this.options.isForegroundBusy?.(agentId)) return skip('foreground_busy');

    let completedInCycle = 0;
    let lastResult: CliDreamingRunResult = skip('no_new_transcript');
    while (true) {
      const res = await this.runInternal(agentId, undefined, { automatic: true, nowMs, completedInCycle });
      lastResult = res;
      if (res.status === 'completed') {
        completedInCycle += 1;
        if (res.more) {
          nowMs = Math.max(nowMs, this.nowFn());
          continue;
        }
        break;
      }
      if (res.status === 'skipped' && (res.reason === 'nothing_to_retain' || res.reason === 'no_new_transcript') && res.more) {
        completedInCycle += 1;
        nowMs = Math.max(nowMs, this.nowFn());
        continue;
      }
      break;
    }

    // Advance automatic cycle completion ONLY when the entire cycle succeeded (or had nothing to retain).
    const finishedCleanly =
      lastResult.status === 'completed'
      || (lastResult.status === 'skipped' && (lastResult.reason === 'nothing_to_retain' || lastResult.reason === 'no_new_transcript'));
    if (finishedCleanly) {
      const latest = this.ensureState(context.ledger, agentId, cfg, Math.max(nowMs, this.nowFn()));
      const finishedAt = Math.max(nowMs, this.nowFn());
      const anchorHour = cfg.knowledge?.dreaming?.nightlyHour ?? DEFAULT_DREAMING_SCHEDULE.nightlyHour;
      const slot = cycleSlotKey(finishedAt, tz, anchorHour);
      latest.failures = 0;
      delete latest.retryAt;
      latest.lastError = null;
      latest.lastSuccessAutomatic = finishedAt;
      if (cfg.knowledge?.dreaming?.intervalMs === undefined) {
        latest.lastCompletedCycle = slot;
        latest.lastConsolidatedCycle = slot;
      }
      latest.updatedAt = finishedAt;
      context.ledger.saveDreamingState(latest);
    }
    return lastResult;
  }

  /** Execute one manual sandboxed 2-stage (`extract` -> `consolidate`) Dreaming pass for `agentId`. */
  run(agentId: string, request?: DreamingRequest): Promise<CliDreamingRunResult> {
    return this.runInternal(agentId, request, { automatic: false, nowMs: this.nowFn(), completedInCycle: 0 });
  }

  private runInternal(
    agentId: string,
    request: DreamingRequest | undefined,
    meta: { automatic: boolean; nowMs: number; completedInCycle: number },
  ): Promise<CliDreamingRunResult> {
    const runId = `dream-${randomUUID().slice(0, 12)}`;
    if (this.inFlight.has(agentId)) {
      return Promise.resolve({ runId, agentId, status: 'skipped', changedPaths: [], repairTurnsUsed: 0, reason: 'busy' });
    }
    if (request?.signal?.aborted) {
      return Promise.resolve({ runId, agentId, status: 'skipped', changedPaths: [], repairTurnsUsed: 0, reason: 'cancelled' });
    }
    const timeoutMs = positiveMs(this.options.timeoutMs, DEFAULT_CLI_DREAMING_TIMEOUT_MS);
    const abortGraceMs = positiveMs(this.options.abortGraceMs, Math.min(DEFAULT_CLI_DREAMING_ABORT_GRACE_MS, Math.max(50, timeoutMs)));
    const forceDelayMs = abortGraceMs * 3;
    const runController = new AbortController();
    this.activeControllers.add(runController);
    const runState: {
      timedOut: boolean;
      timeoutError?: Error;
      finalized: boolean;
      cleanupStage?: () => void;
      cleanup?: Promise<void>;
      recordTimeoutNotice?: (msg: string) => void;
      finalizeTimeout?: (err: Error) => CliDreamingRunResult;
    } = { timedOut: false, finalized: false };

    const forwardAbort = () => {
      if (!runController.signal.aborted) {
        runController.abort(request?.signal?.reason ?? new Error('Dreaming cancelled'));
      }
    };
    if (request?.signal) {
      if (request.signal.aborted) forwardAbort();
      else request.signal.addEventListener('abort', forwardAbort, { once: true });
    }

    let resolveTask!: (value: CliDreamingRunResult) => void;
    let rejectTask!: (error: unknown) => void;
    const task = new Promise<CliDreamingRunResult>((resolve, reject) => {
      resolveTask = resolve;
      rejectTask = reject;
    });
    this.inFlight.set(agentId, task);
    const releaseSleepAssertion = this.sleepInhibitor.acquire();
    // Subscribe once at admission. A close rejection can settle before an existing
    // waiter gets another turn to look up the cleanup after the receipt.
    const pending = this.cleanups.get(agentId) ?? new Set<Promise<void>>();
    this.cleanups.set(agentId, pending);
    const drained = task.then(() => runState.cleanup);
    pending.add(drained);
    void drained.catch(error => console.error('[CliDreamingRunner] run or stage cleanup failed', error))
      .finally(() => {
        pending.delete(drained);
        if (!pending.size) this.cleanups.delete(agentId);
      });

    let settled = false;
    let watchdogTimer: ReturnType<typeof setTimeout> | undefined;
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    const clearWatchdog = () => {
      if (watchdogTimer !== undefined) { clearTimeout(watchdogTimer); watchdogTimer = undefined; }
      if (forceTimer !== undefined) { clearTimeout(forceTimer); forceTimer = undefined; }
      request?.signal?.removeEventListener('abort', forwardAbort);
      this.activeControllers.delete(runController);
    };
    const releaseInFlight = () => {
      releaseSleepAssertion();
      if (this.inFlight.get(agentId) === task) this.inFlight.delete(agentId);
    };
    const finish = (outcome: { ok: true; value: CliDreamingRunResult } | { ok: false; error: unknown }) => {
      if (settled) return;
      settled = true;
      clearWatchdog();
      releaseInFlight();
      if (outcome.ok) resolveTask(outcome.value);
      else rejectTask(outcome.error);
    };

    watchdogTimer = setTimeout(() => {
      if (settled) return;
      runState.timedOut = true;
      runState.timeoutError = new Error(`${CLI_DREAMING_TIMEOUT_CODE}: Dreaming exceeded ${timeoutMs}ms total timeout`);
      console.warn(`[CliDreamingRunner] ${CLI_DREAMING_TIMEOUT_CODE}: Dreaming exceeded total timeout (agent=${agentId}, runId=${runId}, timeoutMs=${timeoutMs}); aborting.`);
      try { runState.recordTimeoutNotice?.(runState.timeoutError.message); } catch { /* ignore notice failures */ }
      runController.abort(runState.timeoutError);
      forceTimer = setTimeout(() => {
        if (settled) return;
        const timeoutErr = runState.timeoutError ?? new Error(`${CLI_DREAMING_TIMEOUT_CODE}: Dreaming exceeded ${timeoutMs}ms total timeout`);
        releaseInFlight();
        let fallbackResult: CliDreamingRunResult = {
          runId,
          agentId,
          status: 'failed',
          changedPaths: [],
          repairTurnsUsed: 0,
          reason: timeoutErr.message,
        };
        try {
          if (runState.finalizeTimeout && !runState.finalized) {
            fallbackResult = runState.finalizeTimeout(timeoutErr);
          }
        } catch {
          runState.finalized = true;
        } finally {
          runState.finalized = true;
          try { runState.cleanupStage?.(); } catch (error) { runState.cleanup = Promise.reject(error); }
        }
        finish({ ok: true, value: fallbackResult });
      }, forceDelayMs);
      forceTimer.unref?.();
    }, timeoutMs);
    watchdogTimer.unref?.();

    this.execute(agentId, runId, request, meta, runController.signal, abortGraceMs, runState).then(
      value => finish({ ok: true, value }),
      error => finish({ ok: false, error }),
    );
    return task;
  }

  private async execute(
    agentId: string,
    runId: string,
    request: DreamingRequest | undefined,
    meta: { automatic: boolean; nowMs: number; completedInCycle: number },
    signal: AbortSignal,
    abortGraceMs: number,
    runState: {
      timedOut: boolean;
      timeoutError?: Error;
      finalized: boolean;
      cleanupStage?: () => void;
      cleanup?: Promise<void>;
      recordTimeoutNotice?: (msg: string) => void;
      finalizeTimeout?: (err: Error) => CliDreamingRunResult;
    },
  ): Promise<CliDreamingRunResult> {
    const changedPaths: string[] = [];
    const facts: Record<string, unknown>[] = [];
    const skip = (reason: string): CliDreamingRunResult =>
      ({ runId, agentId, status: 'skipped', changedPaths, repairTurnsUsed: 0, reason });
    const cfg = this.options.getConfig(agentId);
    if (!cfg || !cfg.mainRuntime || cfg.mainRuntime === 'dsh') return skip('not_external_cli');
    if (cfg.knowledge?.enabled === false || cfg.knowledge?.memoryMode === 'legacy') return skip('document_memory_disabled');
    if (!request && cfg.features?.dreaming === false) return skip('automatic_disabled');
    if (this.options.isAgentPaused?.(agentId)) return skip('agent_paused');
    const context = await this.options.getMemoryContext(agentId);
    if (runState.finalized || runState.timedOut) {
      return {
        runId,
        agentId,
        status: 'failed',
        changedPaths,
        repairTurnsUsed: 0,
        reason: runState.timeoutError?.message ?? `${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`,
      };
    }
    if (signal.aborted) return skip('cancelled');
    if (!context) return skip('agent_unavailable');
    const { documents: formalDocs, ledger } = context;
    const nowMs = Math.max(meta.nowMs, this.nowFn());
    const role = roleForConfig(cfg);
    const supportsProactive = role === 'personal' || role === 'global_expert';
    const state = this.ensureState(ledger, agentId, cfg, nowMs);
    if (cfg.knowledge?.dreaming?.intervalMs === undefined && state.lastAttempt !== undefined) {
      const tz = this.effectiveTimeZone();
      const anchorHour = cfg.knowledge?.dreaming?.nightlyHour ?? DEFAULT_DREAMING_SCHEDULE.nightlyHour;
      if (cycleSlotKey(state.lastAttempt, tz, anchorHour) < cycleSlotKey(nowMs, tz, anchorHour)) {
        state.failures = 0;
        delete state.retryAt;
      }
    }
    state.lastAttempt = nowMs;
    state.updatedAt = nowMs;
    ledger.saveDreamingState(state);

    const redact = (value: string) => (this.options.redact ? this.options.redact(value) : value);
    const runtime = cfg.mainRuntime;
    const acpLaunch = isCustomAcpWorkerRuntime(runtime)
      ? this.options.resolveAcpLaunch?.(runtime)
      : undefined;
    const childSessionId = `dreaming-${runId}`;
    const agentSessions = ledger.listSessionsForAgent(agentId);
    const resolvedRootSessionId = this.options.resolveRootSessionId?.(agentId)
      || agentSessions[0]?.sessionId
      || `global:${agentId}`;
    const rootSession = ledger.getSession(resolvedRootSessionId) ?? agentSessions[0];
    const boundAdministrator = (
      rootSession?.ownerRef?.trim()
      || rootSession?.ownerId?.trim()
      || cfg.personal?.ownerId?.trim()
      || ''
    );
    const startedAt = nowMs;
    const initialModel = cfg.model || acpLaunch?.display_name || runtime;
    let toolCount = 0;
    let modelRequested = false;
    let observedModel: string | undefined;
    let totalTokens = 0;
    let reportedUsage = false;
    let completeTotals = true;
    let currentTurn = 0;
    let repairTurnsUsed = 0;
    let failureRecorded = false;

    const recordFailureBackoff = (reason: string) => {
      if (failureRecorded) return;
      failureRecorded = true;
      const nowMs = this.nowFn();
      const latest = this.ensureState(ledger, agentId, cfg, nowMs);
      const tz = this.effectiveTimeZone();
      const anchorHour = cfg.knowledge?.dreaming?.nightlyHour ?? DEFAULT_DREAMING_SCHEDULE.nightlyHour;
      const currentSlot = cycleSlotKey(nowMs, tz, anchorHour);
      const prevFailures =
        cfg.knowledge?.dreaming?.intervalMs !== undefined
          ? latest.failures
          : (latest.lastAttempt !== undefined && cycleSlotKey(latest.lastAttempt, tz, anchorHour) < currentSlot ? 0 : latest.failures);
      latest.failures = prevFailures + 1;
      latest.lastAttempt = nowMs;
      latest.retryAt = nextDreamingRetryAt(nowMs, latest.failures);
      latest.lastError = redact(reason);
      latest.updatedAt = nowMs;
      ledger.saveDreamingState(latest);
    };

    const buildWorkMetrics = () => ({
      tool_count: toolCount,
      model_request_state: (modelRequested ? 'requested' : 'none') as 'requested' | 'none',
      ...(modelRequested ? { model: observedModel || initialModel } : {}),
      ...(reportedUsage && completeTotals ? { usage: { total_tokens: totalTokens } } : {}),
    });

    const recordStageNotice = (message: string) => {
      const clean = redact(message);
      ledger.appendEvent(
        childSessionId,
        Math.max(1, currentTurn),
        'system/notice',
        { turn: Math.max(1, currentTurn), kind: 'dreaming_notice', message: clean, text: clean },
        this.nowFn(),
      );
    };

    const finalizeRun = (params: {
      result: CliDreamingRunResult;
      reviewStatus: 'completed' | 'failed' | 'partial' | 'cancelled';
      summary: string;
      facts?: Record<string, unknown>[];
    }): CliDreamingRunResult => {
      if (runState.finalized) {
        return params.result.reason
          ? { ...params.result, reason: redact(params.result.reason) }
          : params.result;
      }
      runState.finalized = true;
      if (params.reviewStatus === 'failed' || params.reviewStatus === 'partial') {
        recordFailureBackoff(params.result.reason ?? params.summary);
      }
      const endedAt = this.nowFn();
      const safeSummary = redact(params.summary);
      const runFacts = params.facts ?? [];
      ledger.appendEvent(
        childSessionId,
        Math.max(1, currentTurn),
        'user/message',
        {
          id: `${runId}:receipt`,
          source: { kind: 'nano-system', actorId: agentId, channel: 'dreaming-receipt' },
          content: [{ type: 'text', text: `Host memory/Git receipt (authoritative outcome): ${safeSummary}` }],
        },
        endedAt,
      );
      const review: Record<string, unknown> = {
        id: runId,
        agentId,
        rootSessionId: resolvedRootSessionId,
        childSessionId,
        at: startedAt,
        endedAt,
        status: params.reviewStatus,
        kind: 'dreaming',
        title: 'Dreaming · 整合长期记忆',
        stage: 'consolidate',
        summary: safeSummary,
        workMetrics: buildWorkMetrics(),
      };
      ledger.upsertDreamingRun({
        runId,
        agentId,
        rootSessionId: resolvedRootSessionId,
        childSessionId,
        status: params.reviewStatus,
        review,
        updatedAt: endedAt,
      });
      for (const fact of runFacts) {
        ledger.putKnowledgeFact(fact, endedAt);
      }
      this.options.onMemoryUpdated?.(agentId, runFacts, review);
      return params.result.reason
        ? { ...params.result, reason: redact(params.result.reason) }
        : params.result;
    };
    runState.recordTimeoutNotice = recordStageNotice;
    runState.finalizeTimeout = (timeoutErr: Error) => finalizeRun({
      result: {
        runId,
        agentId,
        status: 'failed',
        changedPaths,
        repairTurnsUsed,
        reason: timeoutErr.message,
      },
      reviewStatus: changedPaths.length > 0 ? 'partial' : 'failed',
      summary: changedPaths.length > 0
        ? `Dreaming partially completed before timeout (${changedPaths.length} page(s) saved: ${changedPaths.join(', ')}): ${timeoutErr.message}`
        : `Dreaming failed: ${timeoutErr.message}`,
      facts,
    });

    // Refresh PA source eligibility and prefetch unconsumed task-panel context before evaluating batches.
    let pendingTaskPool: CliDreamingPendingTaskContext[] = [];
    if (this.options.refreshSources && (cfg.personal || cfg.mode === 'global')) {
      try {
        const refreshed = await this.options.refreshSources(agentId, signal);
        if (Array.isArray(refreshed?.pendingTaskContext)) {
          pendingTaskPool = refreshed.pendingTaskContext;
        }
      } catch (error) {
        if (signal.aborted && !runState.timedOut) return skip('cancelled');
        if (cfg.personal) {
          const reason = `sources_refresh_failed: ${error instanceof Error ? error.message : String(error)}`;
          recordStageNotice(`Dreaming blocked before launch: ${reason}`);
          return finalizeRun({
            result: { runId, agentId, status: 'failed', changedPaths: [], repairTurnsUsed: 0, reason },
            reviewStatus: 'failed',
            summary: `Dreaming failed: ${reason}`,
          });
        }
      }
    }

    const policy = await formalDocs.status();
    if (runState.finalized || runState.timedOut) {
      return {
        runId,
        agentId,
        status: 'failed',
        changedPaths,
        repairTurnsUsed: 0,
        reason: runState.timeoutError?.message ?? `${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`,
      };
    }
    if (signal.aborted) return skip('cancelled');
    if (cfg.personal && (policy.sourcesPending || !policy.sources)) {
      const reason = 'sources_pending';
      recordStageNotice('Dreaming blocked before launch: sources_pending (PA source eligibility has not been refreshed).');
      return finalizeRun({
        result: { runId, agentId, status: 'failed', changedPaths: [], repairTurnsUsed: 0, reason },
        reviewStatus: 'failed',
        summary: 'Dreaming failed: sources_pending (PA source eligibility has not been refreshed).',
      });
    }
    const generation = cfg.personal ? policy.generation : undefined;

    // Defensively move any legacy disk proactivity-signals.md into SQLite before foreground or stage runs.
    await isolateDiskProactivitySignalsToLedger(formalDocs, ledger, agentId, role, nowMs, generation, signal);

    const integratedTaskIds = new Set(state.integratedTaskContextIds);
    const batch = ledger.dreamingBatch(
      agentId,
      this.options.references,
      cfg.personal ? policy.sources : undefined,
      request,
      integratedTaskIds,
    );
    if (batch.reason === 'invalid_request_ref') return { ...skip(batch.reason), status: 'failed' };

    let hostTaskSignals: DreamingReadTaskSignal[] = [];
    if (batch.taskReads.length > 0 && this.options.queryTaskReadSignals && cfg.mode === 'global') {
      try {
        hostTaskSignals = await this.options.queryTaskReadSignals(agentId, batch.taskReads, signal);
      } catch (error) {
        if (signal.aborted && !runState.timedOut) return skip('cancelled');
        if (cfg.personal) {
          const reason = `task_signals_refresh_failed: ${error instanceof Error ? error.message : String(error)}`;
          recordStageNotice(`Dreaming blocked before launch: ${reason}`);
          return finalizeRun({
            result: { runId, agentId, status: 'failed', changedPaths: [], repairTurnsUsed: 0, reason },
            reviewStatus: 'failed',
            summary: `Dreaming failed: ${reason}`,
          });
        }
      }
    }
    const readSignalsMap = new Map<string, DreamingReadTaskSignal>();
    for (const item of [...batch.readTaskSignals, ...hostTaskSignals]) {
      const existing = readSignalsMap.get(item.messageId);
      readSignalsMap.set(item.messageId, {
        messageId: item.messageId,
        ref: item.ref ?? existing?.ref,
        human: Boolean(item.human || existing?.human),
      });
    }
    const readSignals = [...readSignalsMap.values()];
    const batchTaskIds = new Set(readSignals.map(item => item.messageId));
    const selectedPending = pendingTaskPool.filter(item => {
      if (integratedTaskIds.has(item.messageId) || batchTaskIds.has(item.messageId)) return false;
      if (cfg.personal && policy.sources) {
        const convRef = item.conversationRef ?? this.options.references.conversationRef(agentId, item.conversationId);
        const base = convRef.replace(/^conversation:/, '').split(':')[0];
        if (!base || !policy.sources.allowed.includes(base) || policy.sources.excluded.includes(base)) return false;
      }
      return true;
    });

    const hasPendingTask = selectedPending.length > 0;
    let cachedRepoIssues: boolean | undefined;
    const checkRepoIssues = async (): Promise<boolean> => {
      if (cachedRepoIssues === undefined) {
        cachedRepoIssues = (await formalDocs.repositoryIssues()).length > 0;
      }
      return cachedRepoIssues;
    };
    if (batch.reason === 'already_processed') return skip('already_processed');
    if (batch.reason === 'no_new_transcript' && !hasPendingTask && !(await checkRepoIssues())) {
      return skip('no_new_transcript');
    }

    const hasHumanTaskDecision =
      readSignals.some(item => item.human && !integratedTaskIds.has(item.messageId))
      || selectedPending.some(item => isHumanTaskRecord(item.text));
    if (meta.automatic) {
      const deferral = shouldDeferLowVolumeCycle({
        settings: cfg.knowledge?.dreaming,
        state,
        nowMs,
        timeZone: this.effectiveTimeZone(),
        substantiveTokens: batch.substantiveTokens,
        hasHumanTaskDecision,
        isInitialSeed: await isInitialSeedMemory(formalDocs),
        hasContinuation: false,
        hasRepoIssues: await checkRepoIssues(),
        hasPendingChildMaterial: false,
        importPending: false,
        isAutomatic: true,
        completedInThisCycle: meta.completedInCycle,
      });
      if (deferral.defer) {
        const latest = this.ensureState(ledger, agentId, cfg, this.nowFn());
        latest.failures = 0;
        delete latest.retryAt;
        latest.lastError = null;
        latest.lastCompletedCycle = deferral.currentSlot;
        latest.updatedAt = this.nowFn();
        ledger.saveDreamingState(latest);
        return skip('deferred_below_min_volume');
      }
    }

    const pausedReason = this.options.pausedReason?.(agentId);
    if (pausedReason) {
      const reason = `runtime_unavailable: ${pausedReason}`;
      recordStageNotice(`Dreaming blocked before launch: ${reason}`);
      return finalizeRun({
        result: { runId, agentId, status: 'failed', changedPaths: [], repairTurnsUsed: 0, reason },
        reviewStatus: 'failed',
        summary: `Dreaming failed: ${reason}`,
      });
    }

    const canPublish = async () => {
      const current = this.options.getConfig(agentId);
      if (!current || current.mainRuntime !== cfg.mainRuntime || current.knowledge?.enabled === false ||
          current.knowledge?.memoryMode === 'legacy' || (!request && current.features?.dreaming === false) ||
          this.options.isAgentPaused?.(agentId) || signal.aborted || runState.finalized) return false;
      const status = await formalDocs.status();
      return generation === undefined || (!status.sourcesPending && status.generation === generation);
    };

    if (isCustomAcpWorkerRuntime(runtime) && !acpLaunch) {
      const reason = `custom_acp_unconfigured:${runtime}`;
      recordStageNotice(`Dreaming aborted before launch: ${reason}`);
      return finalizeRun({
        result: {
          runId,
          agentId,
          status: 'failed',
          changedPaths: [],
          repairTurnsUsed: 0,
          reason,
        },
        reviewStatus: 'failed',
        summary: `Dreaming failed: ${reason}`,
      });
    }

    const runningReview: Record<string, unknown> = {
      id: runId,
      agentId,
      rootSessionId: resolvedRootSessionId,
      childSessionId,
      at: startedAt,
      status: 'running',
      kind: 'dreaming',
      title: 'Dreaming · 整合长期记忆',
      stage: 'consolidate',
    };
    ledger.upsertDreamingRun({
      runId,
      agentId,
      rootSessionId: resolvedRootSessionId,
      childSessionId,
      status: 'running',
      review: runningReview,
      updatedAt: startedAt,
    });
    this.options.onDreamingProgress?.(agentId, runningReview);

    const stageProcesses = new Set<CliProcess>();
    const runRecordedTurn = async (turnOpts: {
      stage: 'extract' | 'consolidate' | 'repair';
      channel: string;
      cwd: string;
      instructions: string;
      prompt: string;
    }) => {
      currentTurn += 1;
      modelRequested = true;
      const outcome = await runStatelessCliTurn({
        stageProcesses,
        runtime,
        acpLaunch,
        redact: this.options.redact,
        cwd: turnOpts.cwd,
        model: cfg.model,
        reasoningEffort: cfg.reasoningEffort,
        instructions: turnOpts.instructions,
        prompt: turnOpts.prompt,
        executableOverride: this.options.executableOverrides?.[runtime],
        signal,
        abortGraceMs,
        isTimedOut: () => runState.timedOut,
        isFinalized: () => runState.finalized,
        timeoutMessage: () => runState.timeoutError?.message ?? `${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`,
        recorder: {
          ledger,
          childSessionId,
          runId,
          agentId,
          turn: currentTurn,
          stage: turnOpts.stage,
          channel: turnOpts.channel,
          initialModel,
          now: () => this.nowFn(),
          onToolCall: () => { toolCount += 1; },
        },
      });
      if (outcome.observedModel) observedModel = outcome.observedModel;
      if (outcome.totalTokens !== null) {
        reportedUsage = true;
        totalTokens += outcome.totalTokens;
      } else {
        completeTotals = false;
      }
      return outcome;
    };

    const agentHome = formalDocs.agentHome;
    const roleDoc = await roleDocument(this.docFs, agentHome).catch(() => ({ content: '', version: null as string | null }));
    const roleAgreement = 'content' in roleDoc && typeof roleDoc.content === 'string'
      ? roleDoc.content.trim().slice(0, roleLimit)
      : '';
    const mainAgentBackground = [
      '<main_agent_background>',
      `<agent_id>${agentId}</agent_id>`,
      `<role>${role}</role>`,
      ...(boundAdministrator ? [`<bound_administrator>${boundAdministrator}</bound_administrator>`] : []),
      ...(roleAgreement ? [`<role_content>\n${roleAgreement}\n</role_content>`] : []),
      '</main_agent_background>',
    ].join('\n');

    const renderedPendingTaskContext = selectedPending.length
      ? selectedPending.map(item => [
          `[task context] · ${item.timeMs > 0 ? new Date(item.timeMs).toISOString() : 'unknown-time'}`,
          `messageId: ${item.messageId}`,
          `conversationId: ${item.conversationRef ?? item.conversationId}`,
          item.text,
        ].join('\n')).join('\n\n')
      : '';
    const repeatedTaskRefs = [...new Set(
      readSignals
        .filter(item => integratedTaskIds.has(item.messageId))
        .map(item => item.ref ?? item.messageId.slice(0, 8)),
    )];

    const stageRoot = mkdtempSync(join(tmpdir(), 'nano-cli-dream-'));
    const stageMemoryDir = join(stageRoot, 'memory');
    const stageRolloutsDir = join(stageRoot, 'rollouts');
    const maxRepairTurns = this.options.maxRepairTurns ?? 2;
    const removeStage = () => {
      try {
        rmSync(stageRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
      } catch {
        // Best-effort temp cleanup so transient Windows handles never mask a completed Dreaming run.
      }
    };
    runState.cleanupStage = () => {
      delete runState.cleanupStage;
      if (!stageProcesses.size) return removeStage();
      // Forced settlement and normal completion share ownership. A slow close must not
      // delay the receipt or release a working directory still held by the process tree.
      runState.cleanup = Promise.all([...stageProcesses].map(proc => proc.close())).then(removeStage);
    };

    try {
      signal.throwIfAborted();
      const beforeBatch = await formalDocs.batchStart();
      signal.throwIfAborted();
      const rawBeforeVersions = await formalDocs.versions();
      const beforeVersions = Object.fromEntries(
        Object.entries(rawBeforeVersions).map(([k, v]) => [k.replace(/\\/g, '/'), v]),
      );

      // Copy ONLY formal memory/ into sandbox stage, excluding _index.md, .git, and any stray signals file.
      copyMemoryToStage(join(agentHome, 'memory'), stageMemoryDir);
      // Materialize private proactivity observation pool ONLY inside ephemeral stage for personal / global_expert.
      const priorSignals = supportsProactive ? ledger.getProactivitySignals(agentId) : null;
      if (supportsProactive && priorSignals) {
        const stageSignalsPath = join(stageMemoryDir, PROACTIVITY_SIGNALS_REL);
        mkdirSync(join(stageMemoryDir, 'knowledge'), { recursive: true });
        writeFileSync(stageSignalsPath, priorSignals, 'utf8');
      }
      mkdirSync(stageRolloutsDir, { recursive: true });

      if (!await canPublish()) {
        if (runState.timedOut) {
          const reason = runState.timeoutError?.message ?? `${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`;
          return finalizeRun({
            result: { runId, agentId, status: 'failed', changedPaths: [], repairTurnsUsed: 0, reason },
            reviewStatus: 'failed',
            summary: `Dreaming failed: ${reason}`,
          });
        }
        return finalizeRun({
          result: skip('sources_changed'),
          reviewStatus: 'cancelled',
          summary: 'Dreaming cancelled: source eligibility changed before extraction.',
        });
      }

      // Stage 1: Extract rollout summary (stateless, zero business tools).
      const extractPromptParts = [
        'Extract durable memory facts from the following recent conversation transcript and task context updates.',
        'Return ONLY the JSON object with `rollout_summary` and `rollout_slug`.',
        '',
        mainAgentBackground,
      ];
      if (repeatedTaskRefs.length) {
        extractPromptParts.push(
          '',
          `Task decisions already consolidated (message refs): ${JSON.stringify(repeatedTaskRefs)}. Later reads are part of the trajectory only. Do not count these decisions again or infer new feedback.`,
        );
      }
      if (batch.transcript.trim()) {
        extractPromptParts.push('', '<recent-transcript>', batch.transcript, '</recent-transcript>');
      }
      if (renderedPendingTaskContext) {
        extractPromptParts.push('', '## Unconsumed task context updates', renderedPendingTaskContext);
      }
      const isRepoRepairOnly = !batch.transcript.trim() && !renderedPendingTaskContext;
      if (isRepoRepairOnly && (await checkRepoIssues())) {
        extractPromptParts.push('', '<repository-repair-required>Formal memory repository has validation issues that must be repaired.</repository-repair-required>');
      }

      const extractOutcome = await runRecordedTurn({
        stage: 'extract',
        channel: 'dreaming-extraction',
        cwd: stageRoot,
        instructions: extractionPromptForRole(role),
        prompt: extractPromptParts.join('\n'),
      });

      if (extractOutcome.state !== 'completed') {
        const reason = `extract_failed: ${extractOutcome.text}`;
        return finalizeRun({
          result: {
            runId,
            agentId,
            status: 'failed',
            changedPaths: [],
            repairTurnsUsed: 0,
            reason,
          },
          reviewStatus: extractOutcome.state === 'interrupted' && !runState.timedOut ? 'cancelled' : 'failed',
          summary: `Dreaming failed during extraction: ${reason}`,
        });
      }

      let rolloutSummary = extractOutcome.text.trim();
      let rolloutSlug = 'session';
      try {
        const cleaned = rolloutSummary.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
        const parsed = JSON.parse(cleaned) as { rollout_summary?: unknown; rollout_slug?: unknown };
        if (typeof parsed.rollout_summary === 'string') rolloutSummary = parsed.rollout_summary.trim();
        if (typeof parsed.rollout_slug === 'string' && parsed.rollout_slug.trim()) {
          rolloutSlug = parsed.rollout_slug.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60);
        }
      } catch {
        // Accept raw markdown if model returned prose instead of strict JSON wrapper.
      }
      if (!rolloutSummary && !isRepoRepairOnly) {
        if (!await canPublish()) {
          if (runState.timedOut) {
            const reason = runState.timeoutError?.message ?? `${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`;
            return finalizeRun({
              result: { runId, agentId, status: 'failed', changedPaths: [], repairTurnsUsed: 0, reason },
              reviewStatus: 'failed',
              summary: `Dreaming failed: ${reason}`,
            });
          }
          return finalizeRun({
            result: skip('sources_changed'),
            reviewStatus: 'cancelled',
            summary: 'Dreaming cancelled: source eligibility changed after extraction.',
          });
        }
        if (batch.keys.length) ledger.confirmDreamingBatch(batch.keys);
        this.recordConsolidatedProgress(ledger, agentId, cfg, readSignals, selectedPending);
        return finalizeRun({
          result: { ...skip('nothing_to_retain'), more: batch.more, requestPending: batch.requestPending },
          reviewStatus: 'completed',
          summary: 'Dreaming completed: no durable facts to retain.',
        });
      }

      const rolloutPath = join(stageRolloutsDir, `${rolloutSlug}.md`);
      writeFileSync(rolloutPath, (rolloutSummary || '(repository repair pass)') + '\n', 'utf8');

      // Stage 2: Consolidate into sandbox stageMemoryDir (strictly sandbox-relative paths; never formal agentHome paths).
      const sandboxRules = [
        'SANDBOX RULES:',
        `- Edit ONLY Markdown files under the current working directory (${stageMemoryDir}). Never write outside this directory.`,
        supportsProactive
          ? '- NEVER create or edit `_index.md` (host-managed). You MAY create, update, or empty `knowledge/proactivity-signals.md` inside this sandbox to track single-occurrence human proactivity signals and promote repeated signals into `MEMORY.md` (never link to `knowledge/proactivity-signals.md` from `MEMORY.md`).'
          : '- NEVER create or edit `_index.md` or `knowledge/proactivity-signals.md`.',
        '- Do NOT run git commands; the host validates and commits atomically after you finish.',
      ];
      const consolidateSystem = [
        consolidationPrompt(role, { sandbox: true }),
        '',
        ...sandboxRules,
      ].join('\n');

      const indexPreview = await buildCompactDreamingIndexPreview(stageMemoryDir, role, DREAMING_INDEX_PREVIEW_LIMIT);
      const consolidatePromptParts = [
        `Consolidate the extracted rollout summary below into the staged memory repository at ${stageMemoryDir}.`,
        '',
        mainAgentBackground,
        '',
        '<memory_index>',
        indexPreview,
        '</memory_index>',
      ];
      if (repeatedTaskRefs.length) {
        consolidatePromptParts.push(
          '',
          `Task decisions already consolidated (message refs): ${JSON.stringify(repeatedTaskRefs)}. Later reads are part of the trajectory only. Do not count these decisions again or infer new feedback.`,
        );
      }
      if (supportsProactive) {
        const currentSignalsText = priorSignals ?? '';
        if (currentSignalsText) {
          consolidatePromptParts.push(
            '',
            `Contents of ${PROACTIVITY_SIGNALS_REL} (in sandbox ${stageMemoryDir}) — background single-signal observation pool (Dreaming-only; never link from MEMORY.md):`,
            '<proactivity_signals>',
            currentSignalsText,
            '</proactivity_signals>',
          );
        }
        const stagePolicyPath = join(stageMemoryDir, PROACTIVITY_POLICY_REL);
        if (existsSync(stagePolicyPath)) {
          const policyBody = readFileSync(stagePolicyPath, 'utf8');
          if (policyBody.length <= proactivityPolicyLimit) {
            consolidatePromptParts.push(
              '',
              `Contents of ${PROACTIVITY_POLICY_REL} (in sandbox ${stageMemoryDir}) — current confirmed proactive playbook (<= ${proactivityPolicyLimit} UTF-16 code units):`,
              '<proactivity_policy>',
              policyBody || '(empty)',
              '</proactivity_policy>',
            );
          } else {
            consolidatePromptParts.push(
              '',
              `Notice for ${PROACTIVITY_POLICY_REL}: file currently has ${policyBody.length} UTF-16 code units (limit ${proactivityPolicyLimit}); condense it within ${proactivityPolicyLimit} UTF-16 code units if updating proactive policy.`,
            );
          }
        }
      }
      if (renderedPendingTaskContext) {
        consolidatePromptParts.push('', '## Unconsumed task context updates', renderedPendingTaskContext);
      }
      consolidatePromptParts.push('', '<rollout-summary>', rolloutSummary || '(repair formal repository issues)', '</rollout-summary>');

      const consolidateOutcome = await runRecordedTurn({
        stage: 'consolidate',
        channel: 'dreaming-consolidation',
        cwd: stageMemoryDir,
        instructions: consolidateSystem,
        prompt: consolidatePromptParts.join('\n'),
      });

      if (consolidateOutcome.state !== 'completed') {
        const reason = `consolidate_failed: ${consolidateOutcome.text}`;
        return finalizeRun({
          result: {
            runId,
            agentId,
            status: 'failed',
            changedPaths: [],
            repairTurnsUsed: 0,
            reason,
          },
          reviewStatus: consolidateOutcome.state === 'interrupted' && !runState.timedOut ? 'cancelled' : 'failed',
          summary: `Dreaming failed during consolidation: ${reason}`,
        });
      }

      // Validate staged memory via MemoryDocuments.consolidationIssues() with up to `maxRepairTurns` repair turns.
      const validateStage = async (): Promise<Array<{ path: string; reason: string }>> => {
        const extraIssues: Array<{ path: string; reason: string }> = [];
        for (const forbidden of HOST_MANAGED_INDEX_FILES) {
          const abs = join(stageMemoryDir, forbidden);
          if (existsSync(abs)) {
            rmSync(abs, { force: true });
            extraIssues.push({ path: forbidden, reason: `${forbidden} is host-managed and must not be created or modified.` });
          }
        }
        const stageDocs = await MemoryDocuments.open(stageRoot, role, this.docFs);
        try {
          const [repoIssues, consolIssues] = await Promise.all([
            stageDocs.repositoryIssues({ allowUncommitted: true }),
            stageDocs.consolidationIssues(),
          ]);
          const contentRepoIssues = repoIssues.filter(
            i => i.reason !== 'Ignored Markdown file is not recorded in Git',
          );
          return [...extraIssues, ...contentRepoIssues, ...consolIssues];
        } finally {
          await stageDocs.close();
        }
      };

      let issues = await validateStage();
      while (issues.length > 0 && repairTurnsUsed < maxRepairTurns) {
        signal.throwIfAborted();
        repairTurnsUsed++;
        const validationReport = [
          `Validation found ${issues.length} issue(s) in the staged memory repository. Fix ALL of them in place:`,
          ...issues.map(i => `- ${i.path}: ${i.reason}`),
        ].join('\n');
        recordStageNotice(validationReport);
        const repairOutcome = await runRecordedTurn({
          stage: 'repair',
          channel: 'dreaming-repair',
          cwd: stageMemoryDir,
          instructions: consolidateSystem,
          prompt: validationReport,
        });
        if (repairOutcome.state !== 'completed') {
          const reason = `repair_failed: ${repairOutcome.text}`;
          return finalizeRun({
            result: {
              runId,
              agentId,
              status: 'failed',
              changedPaths: [],
              repairTurnsUsed,
              issues,
              reason,
            },
            reviewStatus: repairOutcome.state === 'interrupted' && !runState.timedOut ? 'cancelled' : 'failed',
            summary: `Dreaming failed during repair #${repairTurnsUsed}: ${reason}`,
          });
        }
        issues = await validateStage();
      }

      if (issues.length > 0) {
        recordStageNotice(`Validation still failed after ${repairTurnsUsed} repair turn(s):\n${issues.map(i => `- ${i.path}: ${i.reason}`).join('\n')}`);
        return finalizeRun({
          result: {
            runId,
            agentId,
            status: 'failed',
            changedPaths: [],
            repairTurnsUsed,
            issues,
            reason: 'validation_failed_after_repairs',
          },
          reviewStatus: 'failed',
          summary: `Dreaming failed validation after ${repairTurnsUsed} repair turn(s): ${issues.map(i => `${i.path}: ${i.reason}`).join('; ')}`,
        });
      }

      // Optimistic concurrency check against formal Git HEAD before writing back!
      signal.throwIfAborted();
      const currentBatch = await formalDocs.batchStart();
      if (runState.finalized) throw runState.timeoutError ?? new Error(`${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`);
      if (currentBatch.head !== beforeBatch.head) {
        return finalizeRun({
          result: {
            runId,
            agentId,
            status: 'conflict',
            changedPaths: [],
            repairTurnsUsed,
            reason: 'concurrent_memory_update',
          },
          reviewStatus: 'failed',
          summary: 'Dreaming skipped writeback due to concurrent memory update (optimistic concurrency conflict).',
        });
      }

      // Atomically write back validated changed/added/deleted formal pages (never writing proactivity-signals.md to memory/).
      const stagedFiles = listStageMarkdownFiles(stageMemoryDir);
      if (!await canPublish()) {
        if (runState.timedOut) throw runState.timeoutError ?? new Error(`${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`);
        return finalizeRun({
          result: skip('sources_changed'),
          reviewStatus: 'cancelled',
          summary: 'Dreaming cancelled: source eligibility changed before writeback.',
        });
      }
      for (const [relPath, content] of stagedFiles) {
        if (runState.finalized) throw runState.timeoutError ?? new Error(`${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`);
        signal.throwIfAborted();
        if (STAGE_COPY_EXCLUDED_FILES.has(relPath)) continue;
        const beforeHash = beforeVersions[relPath] ?? null;
        const afterHash = sha256(content);
        if (beforeHash === afterHash) continue;
        const receipt = await formalDocs.apply({
          operationId: `${runId}:${relPath}`,
          path: relPath,
          beforeHash,
          content,
        }, generation, signal);
        if (!receipt.saved) {
          const reason = `apply_failed:${relPath}:${receipt.error ?? 'unknown'}`;
          return finalizeRun({
            result: {
              runId,
              agentId,
              status: 'failed',
              changedPaths,
              repairTurnsUsed,
              reason,
            },
            reviewStatus: changedPaths.length > 0 ? 'partial' : 'failed',
            summary: `Dreaming failed while saving ${relPath}: ${receipt.error ?? 'unknown'}`,
            facts,
          });
        }
        changedPaths.push(relPath);
        facts.push({
          id: `${runId}:${relPath}`,
          agentId,
          rootSessionId: resolvedRootSessionId,
          sessionId: childSessionId,
          turn: 1,
          kind: 'memory',
          action: beforeHash === null ? 'add' : 'update',
          path: relPath,
          reviewId: runId,
        });
      }

      // Synchronize pages deleted inside the sandbox (never deleting MEMORY.md or protected host files).
      for (const [relPath, beforeHash] of Object.entries(beforeVersions)) {
        if (runState.finalized) throw runState.timeoutError ?? new Error(`${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`);
        signal.throwIfAborted();
        if (!beforeHash || relPath === 'MEMORY.md' || STAGE_COPY_EXCLUDED_FILES.has(relPath)) continue;
        if (stagedFiles.has(relPath)) continue;
        const receipt = await formalDocs.remove({
          operationId: `${runId}:delete:${relPath}`,
          path: relPath,
          beforeHash,
        }, generation, signal);
        if (!receipt.saved) {
          const reason = `delete_failed:${relPath}:${receipt.error ?? 'unknown'}`;
          return finalizeRun({
            result: {
              runId,
              agentId,
              status: 'failed',
              changedPaths,
              repairTurnsUsed,
              reason,
            },
            reviewStatus: changedPaths.length > 0 ? 'partial' : 'failed',
            summary: `Dreaming failed while removing ${relPath}: ${receipt.error ?? 'unknown'}`,
            facts,
          });
        }
        changedPaths.push(relPath);
        facts.push({
          id: `${runId}:delete:${relPath}`,
          agentId,
          rootSessionId: resolvedRootSessionId,
          sessionId: childSessionId,
          turn: 1,
          kind: 'memory',
          action: 'delete',
          path: relPath,
          reviewId: runId,
        });
      }

      // Deterministically refresh host-managed `_index.md` without LLM tokens.
      if (runState.finalized) throw runState.timeoutError ?? new Error(`${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`);
      signal.throwIfAborted();
      await formalDocs.syncMemoryIndex();
      if (!await canPublish()) {
        if (runState.timedOut) throw runState.timeoutError ?? new Error(`${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`);
        return finalizeRun({
          result: { ...skip('sources_changed'), status: 'conflict', repairTurnsUsed },
          reviewStatus: changedPaths.length > 0 ? 'partial' : 'failed',
          summary: 'Dreaming conflicted: source eligibility changed after writeback.',
          facts,
        });
      }
      if (runState.finalized) throw runState.timeoutError ?? new Error(`${CLI_DREAMING_TIMEOUT_CODE}: Dreaming timed out`);

      // Persist or explicitly clear (`null`) the private observation pool in SQLite (never written to memory/).
      if (supportsProactive) {
        const nextSignals = stagedFiles.get(PROACTIVITY_SIGNALS_REL);
        ledger.setProactivitySignals(agentId, nextSignals && nextSignals.trim() ? nextSignals : null, this.nowFn());
      }

      if (batch.keys.length) ledger.confirmDreamingBatch(batch.keys);
      this.recordConsolidatedProgress(ledger, agentId, cfg, readSignals, selectedPending);

      const summary = changedPaths.length
        ? `Dreaming updated ${changedPaths.length} memory page(s): ${changedPaths.join(', ')}`
        : 'Dreaming completed with no formal memory changes.';

      return finalizeRun({
        result: {
          runId,
          agentId,
          status: 'completed',
          changedPaths,
          more: batch.more,
          requestPending: batch.requestPending,
          repairTurnsUsed,
        },
        reviewStatus: 'completed',
        summary,
        facts,
      });
    } catch (error) {
      const reason = runState.timedOut && runState.timeoutError
        ? runState.timeoutError.message
        : (error instanceof Error ? error.message : String(error));
      if (runState.finalized) {
        return {
          runId,
          agentId,
          status: 'failed',
          changedPaths,
          repairTurnsUsed,
          reason,
        };
      }
      const cancelledByCaller = signal.aborted && !runState.timedOut;
      recordStageNotice(
        runState.timedOut
          ? `Dreaming timed out: ${reason}`
          : cancelledByCaller
            ? `Dreaming cancelled: ${reason}`
            : `Dreaming crashed: ${reason}`,
      );
      return finalizeRun({
        result: {
          runId,
          agentId,
          status: 'failed',
          changedPaths,
          repairTurnsUsed,
          reason,
        },
        reviewStatus: changedPaths.length > 0 ? 'partial' : (cancelledByCaller ? 'cancelled' : 'failed'),
        summary: cancelledByCaller
          ? `Dreaming cancelled: ${reason}`
          : (changedPaths.length > 0
              ? `Dreaming partially completed before failure (${changedPaths.length} page(s) saved: ${changedPaths.join(', ')}): ${reason}`
              : `Dreaming failed: ${reason}`),
        facts,
      });
    } finally {
      runState.cleanupStage?.();
    }
  }

  private recordConsolidatedProgress(
    ledger: HostEventLedger,
    agentId: string,
    cfg: AgentConfiguration,
    readSignals: readonly DreamingReadTaskSignal[],
    selectedPending: readonly CliDreamingPendingTaskContext[],
  ): void {
    const nowMs = this.nowFn();
    const latest = this.ensureState(ledger, agentId, cfg, nowMs);
    const mergedTaskIds = [
      ...new Set([
        ...latest.integratedTaskContextIds,
        ...readSignals.map(item => item.messageId),
        ...selectedPending.map(item => item.messageId),
      ]),
    ].slice(-DREAMING_MAX_INTEGRATED_TASK_IDS);
    const anchorHour = cfg.knowledge?.dreaming?.nightlyHour ?? DEFAULT_DREAMING_SCHEDULE.nightlyHour;
    latest.integratedTaskContextIds = mergedTaskIds;
    latest.lastConsolidatedCycle = cycleSlotKey(nowMs, this.effectiveTimeZone(), anchorHour);
    latest.failures = 0;
    delete latest.retryAt;
    latest.lastError = null;
    latest.updatedAt = nowMs;
    ledger.saveDreamingState(latest);
  }
}
