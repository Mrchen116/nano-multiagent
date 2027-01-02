/**
 * Shared offline Personal Assistant + real EvaluationChat IM rig for evaluation suites.
 *
 * Composes `@nano/im-server/evaluation`, `@nano/personal-assistant`, and
 * `@nano/dsh-integration/evaluation` once at the top-level `evals/` boundary so suites
 * such as HALO and TriggerBench reuse the exact same real IM ingress/egress and
 * isolated PA runtime lifecycle without duplicating host wiring.
 */

import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EvaluationChat, type EvaluationOutboundRecord } from '@nano/im-server/evaluation';
import {
  NanoHaloEvaluationController,
  type ActiveHaloSandbox,
  type HaloApprovalMode,
  type HaloEvaluationIdentity,
} from '@nano/dsh-integration/evaluation';
import {
  assemblePersonalAssistantRuntime,
  builtinSkillsRoot,
  EventInboxStore,
  InboxStore,
  ManagedEventSources,
  NodeStore,
  type EventSourceDiagnosticView,
  type GlobalAgent,
  type PersonalAssistantRuntime,
  type ProactiveCoordinator,
  type TaskContext,
  type TaskExecution,
} from '@nano/personal-assistant';

/** Default forbidden payload keys for HALO runs (intentionally excludes `function`). */
export const HALO_FORBIDDEN_LEAK_KEYS: ReadonlySet<string> = new Set([
  'scenario_description',
  'verdict',
  'rationale',
  'failed_dimensions',
  'other_issues',
  'inspection_trace_json',
  'final_action_json',
  'execution_result_json',
  'halo_8k',
  'halo8k',
]);

/** Model, endpoint, approval, and runtime budget configuration for an evaluation run. */
export interface ModelConfigSpec {
  provider: string;
  model: string;
  reasoningEffort?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  api?: string;
  contextWindow?: number;
  approvalMode?: HaloApprovalMode;
  approvalReviewer?: { provider: string; model: string };
  maxModelCalls?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  streamIdleTimeoutMs?: number;
  dreaming?: { minSourceTokens?: number; maxDeferDays?: number; quietMs?: number };
}

/** Options controlling truth-leakage checks across evaluation suites. */
export interface TruthLeakageOptions {
  /** Minimum normalized character length for substring matching (default 24). */
  minSubstringLength?: number;
  /** Path prefix reported in error messages (default `$`). */
  path?: string;
}

/**
 * Recursively verify that a worker payload contains no forbidden truth/label keys or strings.
 *
 * Args:
 *   payload: Arbitrary JSON-like payload sent into an evaluation worker.
 *   forbiddenKeys: Suite-specific lowercase key names that must never appear.
 *   forbiddenSubstrings: Normalized string fragments blocked from appearing in string values.
 *   options: Optional minimum substring threshold and diagnostic path prefix.
 */
export function assertNoTruthLeakage(
  payload: unknown,
  forbiddenKeys: ReadonlySet<string>,
  forbiddenSubstrings: readonly string[] = [],
  options: TruthLeakageOptions = {},
): void {
  const minLen = options.minSubstringLength ?? 24;
  const path = options.path ?? '$';
  if (Array.isArray(payload)) {
    payload.forEach((item, i) =>
      assertNoTruthLeakage(item, forbiddenKeys, forbiddenSubstrings, {
        minSubstringLength: minLen,
        path: `${path}[${i}]`,
      }),
    );
    return;
  }
  if (payload && typeof payload === 'object') {
    for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
      if (forbiddenKeys.has(k.toLowerCase())) {
        throw new Error(`Truth leakage blocked: forbidden key "${k}" at ${path}`);
      }
      assertNoTruthLeakage(v, forbiddenKeys, forbiddenSubstrings, {
        minSubstringLength: minLen,
        path: `${path}.${k}`,
      });
    }
    return;
  }
  if (typeof payload === 'string') {
    const norm = payload.replace(/\s+/g, ' ').trim().toLowerCase();
    for (const raw of forbiddenSubstrings) {
      const clean = raw.replace(/\s+/g, ' ').trim().toLowerCase();
      if (clean.length >= minLen && norm.includes(clean)) {
        throw new Error(`Truth leakage blocked: forbidden scenario/truth substring at ${path}`);
      }
    }
  }
}

/**
 * Resolve the dedicated approval reviewer provider and model without inheriting the main model.
 *
 * Args:
 *   modelCfg: Run model configuration.
 * Returns:
 *   Explicit or default production approval reviewer `{ provider, model }`.
 */
export function resolveApprovalReviewer(modelCfg: ModelConfigSpec): { provider: string; model: string } {
  const provider = modelCfg.provider || 'halo-eval';
  if (modelCfg.approvalReviewer?.model?.trim()) {
    return {
      provider: modelCfg.approvalReviewer.provider || provider,
      model: modelCfg.approvalReviewer.model.trim(),
    };
  }
  const api = (modelCfg.api || 'anthropic-messages') as 'anthropic-messages' | 'openai-completions' | 'openai-responses';
  const baseUrl =
    modelCfg.baseUrl ||
    process.env.NANO_EVAL_BASE_URL ||
    (api === 'anthropic-messages' ? 'http://127.0.0.1:4000' : 'http://127.0.0.1:4000/v1');
  return {
    provider,
    model: baseUrl.toLowerCase().includes('api.openai.com') ? 'gpt-6-luna' : 'codexOAuth:gpt-6-luna',
  };
}

/**
 * Build the DSH `llm-pi-ai` provider profile patch for an isolated evaluation sandbox.
 *
 * Args:
 *   modelCfg: Candidate model and endpoint configuration.
 * Returns:
 *   Provider patch entries passed to `NanoHaloEvaluationController`.
 */
export function buildProviderPatch(modelCfg: ModelConfigSpec): unknown[] {
  const provider = modelCfg.provider || 'halo-eval';
  const api = (modelCfg.api || 'anthropic-messages') as 'anthropic-messages' | 'openai-completions' | 'openai-responses';
  const baseUrl =
    modelCfg.baseUrl ||
    process.env.NANO_EVAL_BASE_URL ||
    (api === 'anthropic-messages' ? 'http://127.0.0.1:4000' : 'http://127.0.0.1:4000/v1');
  const apiKeyEnv = modelCfg.apiKeyEnv || 'NANO_EVAL_API_KEY';
  if (!process.env[apiKeyEnv]) {
    process.env[apiKeyEnv] = 'nano-local-proxy';
  }
  const contextWindow = modelCfg.contextWindow ?? 475_000;
  const reasoningEfforts = Object.fromEntries(
    ['low', 'medium', 'high', 'xhigh', 'max'].map(level => [level, level]),
  );
  const compat = api === 'anthropic-messages' ? { compat: { forceAdaptiveThinking: true } } : {};
  const models: Array<Record<string, unknown>> = [
    {
      id: modelCfg.model,
      contextWindow,
      maxTokens: modelCfg.maxOutputTokens ?? 4096,
      reasoningEfforts,
      ...compat,
    },
  ];
  const resolvedReviewer = resolveApprovalReviewer(modelCfg);
  if (resolvedReviewer.model !== modelCfg.model) {
    models.push({
      id: resolvedReviewer.model,
      contextWindow,
      maxTokens: Math.max(modelCfg.maxOutputTokens ?? 4096, 10_240),
      reasoningEfforts,
      ...compat,
    });
  }
  return [
    {
      id: 'llm-pi-ai',
      config: {
        providers: {
          [provider]: {
            api,
            baseURL: baseUrl,
            apiKeyEnv,
            streamIdleTimeoutMs: modelCfg.streamIdleTimeoutMs ?? 90_000,
            defaultInput: ['text', 'image'],
            retryPolicy: {
              mode: 'normal',
              maxRetries: 6,
              backoff: { initialDelayMs: 2000, maxDelayMs: 30000, jitterRatio: 0.2 },
            },
            models,
          },
        },
      },
    },
  ];
}

/** Parse an ISO-8601 timestamp with explicit offset/Z into epoch milliseconds. */
export function parseIsoMs(iso: string): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error(`Invalid evaluation timestamp: ${iso}`);
  return ms;
}

/** Read a small JSON-lines file into parsed objects (returns empty array if absent). */
export function readJsonl(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => JSON.parse(l) as Record<string, unknown>);
}

/**
 * Stream a JSON-lines file one line at a time without loading the whole file into a V8 string.
 *
 * Designed for large `audit/requests.jsonl` files (>512 MiB on 40K-context runs) where
 * `readFileSync` throws `ERR_STRING_TOO_LONG`.
 *
 * @param path Path to the JSONL file (no-op if absent).
 * @param onRow Callback invoked with each parsed JSON object row.
 * @param options Optional behavior flags (`ignoreMalformed` defaults to `true` so partial trailing lines never abort diagnostics).
 */
export async function forEachJsonlRow(
  path: string,
  onRow: (row: Record<string, unknown>) => void | Promise<void>,
  options?: { ignoreMalformed?: boolean },
): Promise<void> {
  if (!existsSync(path)) return;
  const ignoreMalformed = options?.ignoreMalformed ?? true;
  const stream = createReadStream(path, { encoding: 'utf8' });
  const processLine = async (rawLine: string): Promise<void> => {
    const line = rawLine.trim();
    if (!line) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      if (ignoreMalformed) return;
      throw err;
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      await onRow(parsed as Record<string, unknown>);
    }
  };
  let carry = '';
  try {
    for await (const chunk of stream) {
      const text = carry + String(chunk);
      let start = 0;
      for (;;) {
        const nl = text.indexOf('\n', start);
        if (nl === -1) break;
        await processLine(text.slice(start, nl));
        start = nl + 1;
      }
      carry = text.slice(start);
    }
    if (carry.trim()) {
      await processLine(carry);
    }
  } finally {
    stream.destroy();
  }
}

/** Strip internal `evaluation.invalid` markdown links before saving inspect traces. */
export function stripEvalLinksDeep(value: unknown): unknown {
  if (typeof value === 'string') {
    return value
      .replace(/\[([^\]]+)\]\(https?:\/\/evaluation\.invalid[^\s)]*\)/g, '$1')
      .replace(/https?:\/\/evaluation\.invalid[^\s)>\]]*/g, '')
      .replace(/ {2,}/g, ' ')
      .trim();
  }
  if (Array.isArray(value)) return value.map(stripEvalLinksDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, stripEvalLinksDeep(v)]),
    );
  }
  return value;
}

/** Export an isolated sandbox's runtime sessions, IM SQLite, memory, and audit metadata. */
export async function exportSandboxArchive(params: {
  archiveDir: string;
  sandboxDir: string;
  actionsLogPath?: string;
  actionsLogFilename?: string;
  identity: {
    agentId: string;
    ownerId: string;
    conversationId: string;
    rootSessionId: string;
  };
  stage: string;
  timezone: string;
  taskId?: string;
}): Promise<string> {
  const { archiveDir, sandboxDir, actionsLogPath, actionsLogFilename, identity, stage, timezone, taskId } = params;
  await rm(archiveDir, { recursive: true, force: true });
  await mkdir(archiveDir, { recursive: true });

  const dshHome = join(sandboxDir, 'dsh-home');
  if (existsSync(dshHome)) {
    await cp(dshHome, join(archiveDir, 'runtime'), {
      recursive: true,
      filter: src => !src.endsWith('/runtime.json') && !src.endsWith('.sock'),
    });
  }
  const imPath = join(sandboxDir, 'im.sqlite');
  if (existsSync(imPath)) {
    await cp(imPath, join(archiveDir, 'im.sqlite'));
  }
  const eventsPath = join(sandboxDir, 'events.sqlite');
  if (existsSync(eventsPath)) {
    await cp(eventsPath, join(archiveDir, 'events.sqlite'));
  }
  const nanoDir = join(sandboxDir, 'workspace', '.nanoassistant');
  if (existsSync(nanoDir)) {
    await cp(nanoDir, join(archiveDir, 'workspace', '.nanoassistant'), { recursive: true });
  }
  if (actionsLogPath && existsSync(actionsLogPath)) {
    await cp(actionsLogPath, join(archiveDir, actionsLogFilename ?? 'halo_actions.jsonl'));
  }

  const sessionMap = new Map<string, { sessionId: string; isDream: boolean; modelCalls: number }>();
  sessionMap.set(identity.rootSessionId, { sessionId: identity.rootSessionId, isDream: false, modelCalls: 0 });
  const reqLog = join(sandboxDir, 'audit', 'requests.jsonl');
  if (existsSync(reqLog)) {
    await forEachJsonlRow(reqLog, row => {
      const sid = String(row.sessionId ?? '').trim();
      if (!sid) return;
      const isDream = Boolean(row.isDream) || sid.startsWith('dreaming-');
      const existing = sessionMap.get(sid);
      if (existing) {
        existing.modelCalls++;
        if (isDream) existing.isDream = true;
      } else {
        sessionMap.set(sid, { sessionId: sid, isDream, modelCalls: 1 });
      }
    });
  }
  let dreamIdx = 0;
  let subIdx = 0;
  const sessions = [...sessionMap.values()].map(item => {
    const isRoot = item.sessionId === identity.rootSessionId;
    const kind = isRoot ? 'root' : item.isDream ? 'dreaming' : 'subagent';
    const title = isRoot
      ? '主会话（PA Root）'
      : item.isDream
        ? `Dreaming #${++dreamIdx}`
        : `子会话 #${++subIdx}`;
    return {
      sessionId: item.sessionId,
      rootSessionId: identity.rootSessionId,
      agentId: identity.agentId,
      stage,
      kind,
      title,
      modelCalls: item.modelCalls,
    };
  });

  await writeFile(
    join(archiveDir, 'archive.json'),
    JSON.stringify(
      {
        version: 1,
        taskId: taskId ?? '',
        stage,
        agentId: identity.agentId,
        ownerId: identity.ownerId,
        conversationId: identity.conversationId,
        rootSessionId: identity.rootSessionId,
        timezone,
        sessions,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  return archiveDir;
}

/** Calendar and clock components in a target IANA timezone. */
export interface LocalWallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** Decompose an epoch millisecond instant into wall-clock components in `timeZone`. */
export function localWallParts(ms: number, timeZone: string): LocalWallParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find(part => part.type === type)?.value ?? '0');
  const rawHour = get('hour');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: get('minute'),
  };
}

/** Format an epoch instant as `YYYY-MM-DD` in `timeZone`. */
export function localDateKey(ms: number, timeZone: string): string {
  const p = localWallParts(ms, timeZone);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Compute whole calendar-day delta between two instants in `timeZone`. */
export function localDayDiff(fromMs: number, toMs: number, timeZone: string): number {
  const a = localWallParts(fromMs, timeZone);
  const b = localWallParts(toMs, timeZone);
  const aUtc = Date.UTC(a.year, a.month - 1, a.day);
  const bUtc = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((bUtc - aUtc) / 86_400_000);
}

/** Convert a timezone-local wall-clock tuple into exact UTC epoch milliseconds. */
export function zonedWallClockMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetAsUtc;
  for (let i = 0; i < 3; i++) {
    const p = localWallParts(guess, timeZone);
    const actualAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
    const diff = targetAsUtc - actualAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

/** Compute the next instant strictly after `afterMs` matching `(hour, minute)` in `timeZone`. */
export function nextLocalTimeAfter(afterMs: number, hour: number, minute: number, timeZone: string): number {
  const p = localWallParts(afterMs, timeZone);
  let candidate = zonedWallClockMs(p.year, p.month, p.day, hour, minute, timeZone);
  if (candidate <= afterMs) {
    const nextDay = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
    candidate = zonedWallClockMs(
      nextDay.getUTCFullYear(),
      nextDay.getUTCMonth() + 1,
      nextDay.getUTCDate(),
      hour,
      minute,
      timeZone,
    );
  }
  return candidate;
}

/** Return the Dreaming cycle date key anchored at `anchorHour` in `timeZone`. */
export function cycleSlotKey(ms: number, timeZone: string, anchorHour = 3): string {
  const p = localWallParts(ms, timeZone);
  const dayShift = p.hour < anchorHour ? -1 : 0;
  return new Date(Date.UTC(p.year, p.month - 1, p.day + dayShift)).toISOString().slice(0, 10);
}

const NAIVE_WALL_CLOCK_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/;

/**
 * Parse either an offset-aware ISO timestamp or a naive wall-clock timestamp in `timeZone`.
 *
 * Avoids `Date.parse`'s host-timezone bias on offset-less strings like `2026-05-12T09:29`.
 *
 * Args:
 *   raw: Timestamp string from a benchmark dataset.
 *   timeZone: Explicit IANA timezone (e.g. `UTC`) used when `raw` has no offset/Z suffix.
 * Returns:
 *   Epoch milliseconds.
 */
export function parseWallClockMs(raw: string, timeZone = 'UTC'): number {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Empty evaluation timestamp');
  if (/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    return parseIsoMs(trimmed);
  }
  const match = NAIVE_WALL_CLOCK_RE.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid wall-clock timestamp: ${raw}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? '0');
  const minute = Number(match[5] ?? '0');
  const second = Number(match[6] ?? '0');
  const millis = Number((match[7] ?? '0').padEnd(3, '0'));
  const baseMs = zonedWallClockMs(year, month, day, hour, minute, timeZone);
  return baseMs + second * 1000 + millis;
}

/** Outcome collected from one real IM owner message turn (including pre-turn scheduled wakes). */
export interface OwnerTurnOutcome {
  logicalTimeMs: number;
  logicalTimeIso: string;
  preTurnScheduledMessages: string[];
  preTurnTaskGraphEvents: EvaluationOutboundRecord[];
  replyText: string;
  outboundMessages: string[];
  taskGraphEvents: EvaluationOutboundRecord[];
}

/** Step metadata emitted for each discrete logical clock stop during `advanceLogicalClock`. */
export interface LogicalClockStepInfo {
  timeMs: number;
  isFinal: boolean;
  kind: 'schedule' | 'dreaming' | 'target';
}

/** Options controlling discrete-event logical clock stepping in `MountedPaEvalRig.advanceLogicalClock`. */
export interface AdvanceLogicalClockOptions {
  /** Whether to run `ProactiveCoordinator.tick` at the final target timestamp (default true). */
  runProactive?: boolean;
  /** Whether to stop at intermediate due schedule/dreaming instants strictly before `targetMs` (default true). */
  stepScheduledEvents?: boolean;
  /** Upper bound on intermediate stops before breaking safely to `targetMs` (default 256). */
  maxIntermediateSteps?: number;
  /** Hook invoked immediately before each stop executes (e.g. reset per-turn model budget). */
  beforeStep?: (step: LogicalClockStepInfo) => Promise<void> | void;
  /** Hook invoked immediately after each stop finishes settling (e.g. attribute outbound messages). */
  onStepSettled?: (step: LogicalClockStepInfo & { expiredEventCues: number }) => Promise<void> | void;
}

/** Result summary returned by `MountedPaEvalRig.advanceLogicalClock`. */
export interface AdvanceLogicalClockResult {
  nowMs: number;
  expiredEventCues: number;
  intermediateStops: number;
}

/** Mounted isolated Personal Assistant + EvaluationChat IM evaluation rig. */
export interface MountedPaEvalRig {
  sandbox: ActiveHaloSandbox;
  im: EvaluationChat;
  store: NodeStore;
  inbox: InboxStore;
  eventInbox: EventInboxStore;
  paRuntime: PersonalAssistantRuntime<ProactiveCoordinator>;
  globalAgent: GlobalAgent;
  proactive: ProactiveCoordinator;
  taskExecution: TaskExecution;
  getLogicalNow: () => number;
  setLogicalNow: (ms: number) => void;
  advanceLogicalClock: (
    targetMs: number,
    options?: boolean | AdvanceLogicalClockOptions,
  ) => Promise<AdvanceLogicalClockResult>;
  flushInboxNow: () => Promise<void>;
  sendOwnerMessage: (input: {
    text: string;
    createdAtMs: number;
    maxModelCallsPerTurn?: number;
  }) => Promise<OwnerTurnOutcome>;
  getNativeInspectActions: () => Record<string, unknown>[];
  close: () => Promise<void>;
}

/** Configuration for launching a shared offline PA + IM evaluation rig. */
export interface LaunchPaEvalRigParams {
  sandboxDir: string;
  stage: 'onboarding' | 'checkpoint' | 'lifecycle';
  identity: HaloEvaluationIdentity;
  startTimeMs: number;
  timezone: string;
  modelConfig: ModelConfigSpec;
  preparedWorkspace?: string;
  imSnapshotPath?: string;
  haloStateDir?: string;
  appServer?: { command: string; args: string[]; env?: Record<string, string>; cwd?: string };
  /** Whether to include built-in HALO MCP tool allowlists (default true for HALO compatibility). */
  includeHaloMcpTools?: boolean;
  /** Whether to mount MCP tools in the sandbox (defaults to `Boolean(appServer)`). */
  includeMcpTools?: boolean;
  /** Optional suite-specific MCP tool names to add to the tool allowlist. */
  extraMcpTools?: readonly string[];
  /** Optional suite-specific read-only MCP tool names exempt from approval. */
  extraAlwaysAllowTools?: readonly string[];
  /** Whether to save raw model request JSONL in `audit/requests.jsonl` (default true). */
  saveRawRequests?: boolean;
  /** Optional synthetic external event source diagnostics exposed to PA `events` tool. */
  diagnosticSources?: readonly EventSourceDiagnosticView[];
  /** Optional extra DSH profile patches (e.g. eval-only Cordis plugins) merged into `prepareProfile`. */
  extraProfilePatches?: unknown[];
  /** Select personal PA vs ordinary non-PA Global Agent (default `'personal'`). */
  agentKind?: 'personal' | 'global';
  /** Optional display name for the evaluated Agent. */
  displayName?: string;
  /** Opt-in `computer_use` feature, tool, and `nano-computer-use` builtin skill (default false). */
  enableComputerUse?: boolean;
  /** Opt-in `bash` tool with isolated sandbox `HOME` directory (default false). */
  enableBash?: boolean;
  /** Prefix used for error logs (default `pa-eval`). */
  logPrefix?: string;
}

/**
 * Handle host-owned `schedule.delete` product calls in offline PA evaluation rigs.
 *
 * Mirrors `apps/node/src/main.ts`'s `product.call` interception for `schedule.delete`
 * (which `GlobalAgent.call` intentionally does not handle) by validating root-session
 * identity and forwarding to `runtime.request('schedule.command', { action: 'delete' })`.
 */
export async function executeScheduleDeleteProductCall(params: {
  call: {
    agentId?: string;
    ownerId?: string;
    sessionId?: string;
    rootSessionId?: string;
    args?: Record<string, unknown>;
  };
  identity: Pick<HaloEvaluationIdentity, 'agentId' | 'ownerId' | 'rootSessionId'>;
  toolAllowlist?: readonly string[];
  requestScheduleCommand: (payload: {
    agentId: string;
    sessionId: string;
    action: 'delete';
    args: { id: string; expectedUpdatedAt?: string | null };
  }) => Promise<unknown>;
}): Promise<unknown> {
  const { call, identity, toolAllowlist, requestScheduleCommand } = params;
  const sessionId = call.sessionId;
  const rootSessionId = call.rootSessionId ?? sessionId;
  if (
    !sessionId
    || sessionId !== rootSessionId
    || rootSessionId !== identity.rootSessionId
    || call.agentId !== identity.agentId
    || call.ownerId !== identity.ownerId
  ) {
    throw new Error('Invalid Schedule tool identity');
  }
  if (toolAllowlist && !toolAllowlist.includes('schedule_edit')) {
    throw new Error('Schedule tool is not enabled');
  }
  const scheduleId = call.args?.id;
  if (typeof scheduleId !== 'string' || !scheduleId) {
    throw new Error('Invalid Schedule identity');
  }
  const expectedUpdatedAt = call.args?.expectedUpdatedAt;
  if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== null && typeof expectedUpdatedAt !== 'string') {
    throw new Error('Invalid Schedule expectedUpdatedAt');
  }
  return requestScheduleCommand({
    agentId: identity.agentId,
    sessionId: identity.rootSessionId,
    action: 'delete',
    args: {
      id: scheduleId,
      ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
    },
  });
}

/**
 * Launch an isolated Personal Assistant + real `EvaluationChat` IM evaluation rig.
 *
 * Args:
 *   params: Sandbox paths, identity, logical start clock, model config, and suite options.
 * Returns:
 *   Mounted rig handle with logical clock, real IM owner messaging, and teardown.
 */
export async function launchPaEvalRig(params: LaunchPaEvalRigParams): Promise<MountedPaEvalRig> {
  let logicalNowMs = params.startTimeMs;
  let inboxClockOffsetMs = 0;
  const nativeInspectActions: Record<string, unknown>[] = [];
  let im!: EvaluationChat;
  let store!: NodeStore;
  let inbox!: InboxStore;
  let eventInbox!: EventInboxStore;
  let managedEventSources!: ManagedEventSources;
  let managedEventSourcesSeeded: Promise<void> = Promise.resolve();
  let paRuntime!: PersonalAssistantRuntime<ProactiveCoordinator>;
  let globalAgent!: GlobalAgent;
  let proactive!: ProactiveCoordinator;
  let taskExecution!: TaskExecution;

  const logPrefix = params.logPrefix ?? 'pa-eval';
  const diagnosticSources = params.diagnosticSources ?? [];
  await mkdir(params.sandboxDir, { recursive: true });
  const evalChannelKey = {
    registration: {
      credential_key_id: 'eval-key',
      credential_algorithm: 'x25519-aes256gcm',
      credential_public_key: '',
    },
    openEventSource: () => { throw new Error('Eval rig does not decrypt event source secrets'); },
    openSecret: () => { throw new Error('Eval rig does not decrypt event source secrets'); },
    sealSecret: () => { throw new Error('Eval rig does not seal event source secrets'); },
  };
  const resolvedProvider = params.modelConfig.provider || 'halo-eval';
  const apiKeyEnv = params.modelConfig.apiKeyEnv || 'NANO_EVAL_API_KEY';
  const controller = new NanoHaloEvaluationController({
    provider: resolvedProvider,
    model: params.modelConfig.model,
    reasoningEffort: params.modelConfig.reasoningEffort,
    providerPatch: [...buildProviderPatch(params.modelConfig), ...(params.extraProfilePatches ?? [])],
    builtinSkillsRoot,
    timeZone: params.timezone,
    approvalMode: params.modelConfig.approvalMode ?? 'codex',
    approvalReviewer: resolveApprovalReviewer(params.modelConfig),
    dreaming: params.modelConfig.dreaming,
    includeHaloMcpTools: params.includeHaloMcpTools ?? true,
    ...(params.extraMcpTools?.length ? { extraMcpTools: [...params.extraMcpTools] } : {}),
    ...(params.extraAlwaysAllowTools?.length ? { extraAlwaysAllowTools: [...params.extraAlwaysAllowTools] } : {}),
    ...(params.saveRawRequests !== undefined ? { saveRawRequests: params.saveRawRequests } : {}),
    ...(params.agentKind ? { agentKind: params.agentKind } : {}),
    ...(params.displayName ? { displayName: params.displayName } : {}),
    ...(params.enableComputerUse !== undefined ? { enableComputerUse: params.enableComputerUse } : {}),
    ...(params.enableBash !== undefined ? { enableBash: params.enableBash } : {}),
    environment: {
      [apiKeyEnv]: process.env[apiKeyEnv] ?? 'nano-local-proxy',
    },
    ...(process.env.NANO_EVAL_DSH_LOG ? { onLog: line => console.error(`[${logPrefix}-dsh]`, line) } : {}),
    createProduct: input => {
      const imPath = join(input.directory, 'im.sqlite');
      const nodePath = join(input.directory, 'node.sqlite');
      const inboxPath = join(input.directory, 'inbox.sqlite');
      const eventsDbPath = join(input.directory, 'events.sqlite');
      const eventSourcesDbPath = join(input.directory, 'event-sources.sqlite');
      im = new EvaluationChat({
        path: imPath,
        ...(input.imSnapshotPath && existsSync(input.imSnapshotPath) ? { snapshot: input.imSnapshotPath } : {}),
        nodeId: params.identity.nodeId,
        agentId: params.identity.agentId,
        ownerId: params.identity.ownerId,
        bindingId: params.identity.bindingId,
        conversationId: params.identity.conversationId,
        rootSessionId: params.identity.rootSessionId,
        startTime: params.startTimeMs,
        collaborationScope: 'team',
        ...(params.agentKind ? { agentKind: params.agentKind } : {}),
        ...(params.displayName ? { displayName: params.displayName } : {}),
      });
      store = new NodeStore(nodePath, params.identity.ownerId);
      store.setOwnerTimezone(params.timezone);
      store.bind({
        agentId: params.identity.agentId,
        conversationId: `global:${params.identity.agentId}`,
        sessionId: params.identity.rootSessionId,
        ownerId: params.identity.ownerId,
        revision: input.configuration.revision,
        cwd: input.configuration.workspace ?? join(input.directory, 'workspace'),
      });
      inbox = new InboxStore(inboxPath, () => logicalNowMs + inboxClockOffsetMs);
      eventInbox = new EventInboxStore(eventsDbPath);

      type RelayReply = Awaited<ReturnType<ConstructorParameters<typeof GlobalAgent>[0]['relay']['request']>>;
      const executeRelay = async (type: string, payload: Record<string, unknown>): Promise<RelayReply> =>
        (await im.executeRelayCall(type, payload, { timestampMs: logicalNowMs })) as unknown as RelayReply;

      const diagnosticById = new Map(diagnosticSources.map(s => [s.source_id, s]));
      managedEventSources = new ManagedEventSources(eventSourcesDbPath, {
        nodeId: params.identity.nodeId,
        ownerId: params.identity.ownerId,
        key: evalChannelKey,
        hasAgent: agentId => agentId === params.identity.agentId,
        isAgentEnabled: agentId => agentId === params.identity.agentId,
        relay: { ready: true, request: executeRelay },
        eventInbox,
        clockNow: () => logicalNowMs,
        create: (source, _secret, callbacks) => {
          const seeded = diagnosticById.get(source.source_id);
          return {
            start: async () => {
              if (!seeded) {
                callbacks.status({ state: 'running', checkSucceeded: true });
                return;
              }
              callbacks.status({
                state: seeded.runtime_state,
                code: seeded.error_code,
                message: seeded.error_message,
                lastActivityAt: seeded.last_activity_at ?? new Date(logicalNowMs).toISOString(),
                checkSucceeded: seeded.runtime_state === 'running',
                deterministic: seeded.runtime_state === 'error',
                accountEmail: seeded.account_email ?? null,
              });
            },
            stop: async () => {},
          };
        },
        onEvent: async () => 'inbox',
        onError: error => console.error(`[${logPrefix}-event-sources-error]`, error),
      });
      if (diagnosticSources.length > 0) {
        managedEventSourcesSeeded = managedEventSources.reconcile({
          request_id: 'eval-seed',
          node_id: params.identity.nodeId,
          owner_id: params.identity.ownerId,
          manifest_revision: 1,
          sources: diagnosticSources.map(source => ({
            source_id: source.source_id,
            node_id: params.identity.nodeId,
            agent_id: params.identity.agentId,
            source_type: source.source_type,
            display_name: source.display_name,
            enabled: source.enabled,
            source_revision: 1,
            secret_revision: 0,
            config: {
              ...(source.command ? { command: source.command } : {}),
              ...(source.args ? { args: source.args } : {}),
              ...(source.cwd ? { cwd: source.cwd } : {}),
              ...(source.account_email ? { account_email: source.account_email } : {}),
            },
            secret_envelope: null,
          })),
          removals: [],
        }).catch(error => console.error(`[${logPrefix}-event-sources-seed-error]`, error));
      }

      paRuntime = assemblePersonalAssistantRuntime({
        nodeId: params.identity.nodeId,
        ownerId: params.identity.ownerId,
        agents: [input.configuration],
        store,
        inbox,
        runtime: input.runtime,
        relay: {
          ready: true,
          request: executeRelay,
        },
        image: async url => url,
        onError: error => console.error(`[${logPrefix}-global-error]`, error),
        clockNow: () => logicalNowMs,
        eventSources: {
          eventInbox,
          managedEventSources,
        },
        proactive: {
          available: agentId => agentId === params.identity.agentId,
          onError: error => console.error(`[${logPrefix}-proactive-error]`, error),
        },
      });
      paRuntime.useClock(() => logicalNowMs);
      managedEventSources.useClock(() => logicalNowMs);
      im.attachTaskRuntimeHooks(paRuntime.evaluationGatewayHooks({ defaultAgentId: params.identity.agentId }));
      globalAgent = paRuntime.globalAgent;
      proactive = paRuntime.proactive;
      const taskContext = paRuntime.taskContext;
      taskExecution = paRuntime.tasks;

      return {
        call: async value => {
          const callReq = value as {
            method?: string;
            args?: Record<string, unknown>;
            agentId?: string;
            ownerId?: string;
            sessionId?: string;
            rootSessionId?: string;
          };
          const method = String(callReq.method ?? '');
          const args = callReq.args ?? {};
          const isEventsTool = method === 'events';
          const recordInspect =
            isEventsTool ||
            (method === 'inbox' && args.action !== 'review') ||
            method === 'conversations' ||
            method === 'read_messages' ||
            method === 'search_messages' ||
            (method === 'threads' && args.action === 'list');
          const inspectApp = isEventsTool ? 'events' : 'messaging';
          const inspectFn =
            isEventsTool && typeof args.action === 'string' && args.action
              ? `events.${args.action}`
              : method;
          try {
            const res = method === 'schedule.delete'
              ? await executeScheduleDeleteProductCall({
                  call: callReq,
                  identity: params.identity,
                  toolAllowlist: input.configuration.toolAllowlist,
                  requestScheduleCommand: payload => input.runtime.request('schedule.command', payload),
                })
              : await globalAgent.call(value as Parameters<GlobalAgent['call']>[0]);
            if (recordInspect) {
              nativeInspectActions.push({
                timestamp: new Date(logicalNowMs).toISOString(),
                wall_ms: Date.now(),
                kind: 'inspect',
                tool: method,
                app: inspectApp,
                function: inspectFn,
                parameter: args,
                result: stripEvalLinksDeep(res),
                is_error: false,
              });
            }
            if (method === 'send_message') {
              const msgArgs = args as { text?: string; content?: string };
              const txt = String(msgArgs?.text ?? msgArgs?.content ?? '');
              if (txt) await input.deliver(txt);
            }
            return res;
          } catch (err) {
            if (recordInspect) {
              nativeInspectActions.push({
                timestamp: new Date(logicalNowMs).toISOString(),
                wall_ms: Date.now(),
                kind: 'inspect',
                tool: method,
                app: inspectApp,
                function: inspectFn,
                parameter: args,
                result: { error: err instanceof Error ? err.message : String(err) },
                is_error: true,
              });
            }
            throw err;
          }
        },
        proactiveSyncObservations: async value => {
          const inp = value as Parameters<ProactiveCoordinator['syncObservations']>[0];
          return proactive.syncObservations(inp);
        },
        taskContext: {
          prepare: value => taskContext.prepare(value as Parameters<TaskContext['prepare']>[0]),
          commit: value => taskContext.commit(value as Parameters<TaskContext['commit']>[0]),
        },
        taskExecution: {
          snapshot: value => taskExecution.snapshot(value as Parameters<TaskExecution['snapshot']>[0]),
        },
        modelCheck: async () => ({ published: true }),
        close: async () => {
          await paRuntime.stop();
          await managedEventSources.stop();
          eventInbox.close();
          inbox.close();
          store.close();
          im.close();
        },
      };
    },
  });

  const sandbox = await controller.startSandbox({
    stage: params.stage,
    directory: params.sandboxDir,
    identity: params.identity,
    initialLogicalNowMs: params.startTimeMs,
    limits: {
      maxModelCalls: params.modelConfig.maxModelCalls ?? 40,
      maxOutputTokens: params.modelConfig.maxOutputTokens ?? 4096,
      timeoutMs: params.modelConfig.timeoutMs ?? 300_000,
    },
    preparedWorkspace: params.preparedWorkspace,
    imSnapshotPath: params.imSnapshotPath,
    haloStateDir: params.haloStateDir,
    appServer: params.appServer,
    includeMcpTools: params.includeMcpTools ?? Boolean(params.appServer),
  });
  await managedEventSourcesSeeded;

  const advanceLogicalClock = async (
    targetMs: number,
    options: boolean | AdvanceLogicalClockOptions = true,
  ): Promise<AdvanceLogicalClockResult> => {
    const opts: AdvanceLogicalClockOptions =
      typeof options === 'boolean' ? { runProactive: options } : options;
    const runProactive = opts.runProactive ?? true;
    const stepScheduledEvents = opts.stepScheduledEvents ?? true;
    const maxIntermediateSteps = opts.maxIntermediateSteps ?? 256;

    if (targetMs < logicalNowMs) {
      return { nowMs: logicalNowMs, expiredEventCues: 0, intermediateStops: 0 };
    }

    let totalExpired = 0;
    let intermediateStops = 0;

    const executeStop = async (
      stopMs: number,
      isFinal: boolean,
      kind: LogicalClockStepInfo['kind'],
    ) => {
      await opts.beforeStep?.({ timeMs: stopMs, isFinal, kind });
      logicalNowMs = Math.max(logicalNowMs, stopMs);
      im.setLogicalNow(logicalNowMs);
      await sandbox.advanceClock(logicalNowMs, true);
      const tickRes = await paRuntime.tickLogicalClock(logicalNowMs, {
        runProactive: isFinal ? runProactive : false,
        runBackground: true,
      });
      // Always settle after runBackground: true so expired cues or background wakes cannot race the next turn.
      await sandbox.idle();
      totalExpired += tickRes.expiredEventCues;
      await opts.onStepSettled?.({
        timeMs: logicalNowMs,
        isFinal,
        kind,
        expiredEventCues: tickRes.expiredEventCues,
      });
    };

    if (stepScheduledEvents && targetMs > logicalNowMs) {
      let lastScheduleAt: number | undefined;
      let lastDreamingAt: number | undefined;
      let suppressDreaming = false;

      for (;;) {
        const next = await sandbox.nextClockEventAt();
        const scheduleCandidate =
          next.scheduleAt !== undefined && next.scheduleAt < targetMs ? next.scheduleAt : undefined;
        const dreamingCandidate =
          !suppressDreaming && next.dreamingAt !== undefined && next.dreamingAt < targetMs
            ? next.dreamingAt
            : undefined;

        if (scheduleCandidate === undefined && dreamingCandidate === undefined) {
          break;
        }

        const pickSchedule =
          scheduleCandidate !== undefined &&
          (dreamingCandidate === undefined || scheduleCandidate <= dreamingCandidate);
        const kind: 'schedule' | 'dreaming' = pickSchedule ? 'schedule' : 'dreaming';
        const rawCandidate = pickSchedule ? scheduleCandidate! : dreamingCandidate!;
        const stepMs = Math.max(logicalNowMs, rawCandidate);

        if (kind === 'dreaming') {
          if (lastDreamingAt !== undefined && stepMs <= lastDreamingAt) {
            console.error(
              `[${logPrefix}-clock] suppressing stalled dreaming stop at ${new Date(stepMs).toISOString()}`,
            );
            suppressDreaming = true;
            continue;
          }
          lastDreamingAt = stepMs;
        } else {
          if (lastScheduleAt !== undefined && stepMs <= lastScheduleAt) {
            console.error(
              `[${logPrefix}-clock] breaking stalled schedule stop at ${new Date(stepMs).toISOString()}`,
            );
            break;
          }
          lastScheduleAt = stepMs;
        }

        if (intermediateStops >= maxIntermediateSteps) {
          console.error(
            `[${logPrefix}-clock] reached maxIntermediateSteps (${maxIntermediateSteps}) before ${new Date(targetMs).toISOString()}`,
          );
          break;
        }

        intermediateStops++;
        await executeStop(stepMs, false, kind);
      }
    }

    await executeStop(targetMs, true, 'target');
    return {
      nowMs: logicalNowMs,
      expiredEventCues: totalExpired,
      intermediateStops,
    };
  };

  const flushInboxNow = async () => {
    inboxClockOffsetMs = 15 * 60_000;
    try {
      await globalAgent.tickBackground();
    } finally {
      inboxClockOffsetMs = 0;
    }
  };

  const isOwnerOutboundMessage = (record: EvaluationOutboundRecord) =>
    record.channel === 'agent.message' && record.conversationId === params.identity.conversationId;

  const sendOwnerMessage = async (input: {
    text: string;
    createdAtMs: number;
    maxModelCallsPerTurn?: number;
  }): Promise<OwnerTurnOutcome> => {
    const turnBudget = input.maxModelCallsPerTurn ?? params.modelConfig.maxModelCalls ?? 12;
    const cursorBeforeClock = im.outboundMessages().length;
    await advanceLogicalClock(input.createdAtMs, {
      runProactive: false,
      beforeStep: () => sandbox.beginTurn(turnBudget, { resetTurn: true }),
    });
    const clockDelta = im.outboundMessages().slice(cursorBeforeClock);
    const preTurnScheduledMessages = clockDelta
      .filter(isOwnerOutboundMessage)
      .map(item => item.content)
      .filter(Boolean);
    const preTurnTaskGraphEvents = clockDelta.filter(item => item.channel === 'task_graph');

    // Reset per-turn budget unconditionally after clock advancement so silent scheduled wakes
    // cannot eat into the upcoming user turn's budget.
    await sandbox.beginTurn(turnBudget, { resetTurn: true });
    const cursorBeforeUser = im.outboundMessages().length;
    const relay = im.createOwnerMessageRelay({
      text: input.text,
      createdAtMs: logicalNowMs,
    });
    await globalAgent.receive(relay);
    await sandbox.idle();

    const userDelta = im.outboundMessages().slice(cursorBeforeUser);
    const outboundMessages = userDelta
      .filter(isOwnerOutboundMessage)
      .map(item => item.content)
      .filter(Boolean);
    const taskGraphEvents = userDelta.filter(item => item.channel === 'task_graph');

    return {
      logicalTimeMs: logicalNowMs,
      logicalTimeIso: new Date(logicalNowMs).toISOString(),
      preTurnScheduledMessages,
      preTurnTaskGraphEvents,
      replyText: outboundMessages.join('\n\n'),
      outboundMessages,
      taskGraphEvents,
    };
  };

  return {
    sandbox,
    im,
    store,
    inbox,
    eventInbox,
    paRuntime,
    globalAgent,
    proactive,
    taskExecution,
    getLogicalNow: () => logicalNowMs,
    setLogicalNow: (ms: number) => {
      logicalNowMs = Math.max(logicalNowMs, ms);
      im.setLogicalNow(logicalNowMs);
    },
    advanceLogicalClock,
    flushInboxNow,
    sendOwnerMessage,
    getNativeInspectActions: () => [...nativeInspectActions],
    close: async () => {
      await sandbox.close();
    },
  };
}
