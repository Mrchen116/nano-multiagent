import { randomUUID } from 'node:crypto';
import { cliSearchPath, mergeCliEnvironment } from './cli-environment.js';
import { isDeepStrictEqual } from 'node:util';
import { CliProcess, acknowledged } from './cli-process.js';
import { hostedWorkerMcp, identifyHostedAcpTool, type HostedMcpServerSpec } from './worker-permissions.js';
import { isNativeSubagentToolName } from './auth-probe.js';
import {
  ACP_PERMISSION_WAIT_MAX_RETRIES,
  ACP_PERMISSION_WAIT_RETRY_DELAYS_MS,
  ACP_SESSION_NEW_TIMEOUT_MAX_RETRIES,
  ACP_SESSION_NEW_TIMEOUT_MS,
  ANTIGRAVITY_STARTUP_MAX_ATTEMPTS,
  ANTIGRAVITY_STARTUP_RETRY_DELAYS_MS,
  AcpSessionNewTimeoutError,
  AntigravityDegradedStartupError,
  acpModelChange,
  assertAcpModeSupported,
  buildAcpMcpServers,
  buildAcpTurnUsage,
  extractAcpConfigOptions,
  extractUpdatedAcpModel,
  formatAcpUnexpectedExitError,
  formatAntigravityMissingModeError,
  formatDetails,
  insertDeferredPromptOrdered,
  isAcpPermissionWaitPromptError,
  mergeTrackedAcpToolUpdate,
  normalizeAcpAuthError,
  normalizeAcpToolName,
  sanitizeAcpToolOutput,
  sleepWithSignal,
  type AcpSessionSetup,
  type AcpTurnStats,
  type DeferredAcpPrompt,
  type TrackedAcpTool,
} from './acp-driver-helpers.js';
import type { CliEndState, CliWorkerOptions, TurnEvents } from './drivers.js';

export const ANTIGRAVITY_MAX_INPUT_BYTES = 185_000;

const tokenCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

interface AcpPromptResult {
  stopReason?: string;
  usage?: {
    inputTokens?: unknown;
    outputTokens?: unknown;
    cachedReadTokens?: unknown;
  };
}

export interface AcpV1DriverParams {
  options: CliWorkerOptions;
  executable: string;
  args: string[];
  displayName: string;
  isAntigravity: boolean;
  /** Optional explicit modeId to enforce via `session/set_mode`. When null/undefined, keep agent default mode. */
  mode?: string | null;
  /** Custom env injected ONLY into this worker subprocess. */
  customEnv?: Record<string, string>;
  /** Shared TurnEvents collector owned by the driver. */
  events: TurnEvents;
  /** Target extractor for permission reports (prevents leaking file contents). */
  actionTarget: (input?: Record<string, unknown>) => Record<string, unknown>;
  /** Optional per-worker secret redactor for custom env values. */
  redact?: (text: string) => string;
  /** Optional timeout override in milliseconds for `session/new` startup (defaults to 90_000ms). */
  sessionNewTimeoutMs?: number;
}

/** Shared ACP v1 stdio JSON-RPC worker runtime used by built-in Antigravity and local custom `acp:<slug>` engines. */
export async function runAcpV1Worker(params: AcpV1DriverParams) {
  const hosted = hostedWorkerMcp(
    params.options.mcp,
    params.options.computer,
    params.options.plugins,
    params.options.thread,
    params.options.hostMcp,
  );
  const maxDegradedAttempts = params.isAntigravity && params.mode ? ANTIGRAVITY_STARTUP_MAX_ATTEMPTS : 1;
  let degradedAttempts = 0;
  let sessionNewTimeouts = 0;
  while (true) {
    params.options.signal?.throwIfAborted();
    try {
      return await startAcpV1Attempt(params, hosted);
    } catch (error) {
      if (error instanceof AcpSessionNewTimeoutError) {
        if (sessionNewTimeouts >= ACP_SESSION_NEW_TIMEOUT_MAX_RETRIES) {
          throw error.causeError;
        }
        sessionNewTimeouts++;
        const delayMs = ANTIGRAVITY_STARTUP_RETRY_DELAYS_MS[0];
        await sleepWithSignal(delayMs, params.options.signal);
        continue;
      }
      if (!(error instanceof AntigravityDegradedStartupError)) {
        throw error;
      }
      degradedAttempts++;
      if (degradedAttempts >= maxDegradedAttempts) {
        throw formatAntigravityMissingModeError(params.mode!, error.availableModes, degradedAttempts);
      }
      const delayMs = ANTIGRAVITY_STARTUP_RETRY_DELAYS_MS[
        Math.min(degradedAttempts - 1, ANTIGRAVITY_STARTUP_RETRY_DELAYS_MS.length - 1)
      ]!;
      await sleepWithSignal(delayMs, params.options.signal);
    }
  }
}

async function startAcpV1Attempt(params: AcpV1DriverParams, hosted: HostedMcpServerSpec[]) {
  const {
    options,
    executable,
    args,
    displayName,
    isAntigravity,
    mode,
    customEnv,
    events,
    actionTarget,
    redact,
  } = params;

  const proc = new CliProcess(executable, args, options.cwd, {
    signal: options.signal,
    onActivity: options.onActivity,
    onSpawn: options.onSpawn,
    env: mergeCliEnvironment(options.runtimeEnv ?? {}, customEnv),
    ignoreNonJsonStdout: !isAntigravity,
    // A process error can include the executable selected from one private PATH entry.
    redact: customEnv && cliSearchPath(customEnv) ? text => {
      const message = text.replaceAll(executable, () => displayName);
      return redact ? redact(message) : message;
    } : redact,
    onStdoutLine: isAntigravity
      ? (line) =>
          line.startsWith('Open the following link to authenticate')
            ? new Error('Antigravity CLI is not signed in on this machine. Run agy login first.')
            : undefined
      : undefined,
  });

  let sessionId = options.sessionId ?? '';
  let nextId = 0;
  let nextPromptSeq = 0;
  let msgSeq = 0;
  let model: string | undefined;
  let supportsAppend = false;
  let sentInitialInstructions = Boolean(options.sessionId);
  let stopping = false;
  let inFlightPrompts = 0;
  let assistantDraft = '';
  let thoughtDraft = '';
  let lastAssistantText = '';
  const trackedTools = new Map<string, TrackedAcpTool>();
  const settledToolIds = new Set<string>();
  const pendingPermissionIds = new Set<string | number>();
  const deferredPrompts: DeferredAcpPrompt[] = [];
  let deferredFlushTimer: NodeJS.Timeout | undefined;
  let flushingDeferred = false;

  const clearDeferredPrompts = () => {
    deferredPrompts.length = 0;
    if (deferredFlushTimer) {
      clearTimeout(deferredFlushTimer);
      deferredFlushTimer = undefined;
    }
  };

  const hasFlushableDeferred = () => {
    const head = deferredPrompts[0];
    return Boolean(head && !head.parked);
  };

  const unparkDeferredPrompts = () => {
    for (const item of deferredPrompts) {
      item.parked = false;
      item.waitRetries = 0;
    }
  };

  const scheduleDeferredFlush = (delayMs: number) => {
    if (stopping || proc.ended || pendingPermissionIds.size > 0 || !hasFlushableDeferred()) return;
    if (deferredFlushTimer) {
      clearTimeout(deferredFlushTimer);
      deferredFlushTimer = undefined;
    }
    if (delayMs <= 0) {
      void flushDeferredPrompts();
      return;
    }
    deferredFlushTimer = setTimeout(() => {
      deferredFlushTimer = undefined;
      void flushDeferredPrompts();
    }, delayMs);
    deferredFlushTimer.unref();
  };

  async function dispatchPrompt(entry: { seq: number; turnId: string; wireText: string; waitRetries: number }): Promise<void> {
    const rpcId = ++nextId;
    inFlightPrompts++;
    try {
      const { response } = await proc.sendRequest<AcpPromptResult>(rpcId, {
        jsonrpc: '2.0',
        id: rpcId,
        method: 'session/prompt',
        params: { sessionId, prompt: [{ type: 'text', text: entry.wireText }] },
      });
      void response.then(
        (result) => settlePrompt(entry.turnId, rpcId, { result }),
        (error) =>
          settlePrompt(entry.turnId, rpcId, {
            error,
            interrupted: stopping,
            retryContext: { seq: entry.seq, wireText: entry.wireText, waitRetries: entry.waitRetries },
          }),
      );
    } catch (error) {
      settlePrompt(entry.turnId, rpcId, { error, interrupted: false });
      throw error;
    }
  }

  async function flushDeferredPrompts(): Promise<void> {
    if (flushingDeferred) return;
    flushingDeferred = true;
    try {
      while (!stopping && !proc.ended && pendingPermissionIds.size === 0 && hasFlushableDeferred()) {
        const next = deferredPrompts[0]!;
        if (events.active !== next.turnId) {
          deferredPrompts.shift();
          continue;
        }
        deferredPrompts.shift();
        try {
          await dispatchPrompt(next);
        } catch {
          break;
        }
      }
    } finally {
      flushingDeferred = false;
      if (!stopping && !proc.ended && pendingPermissionIds.size === 0 && hasFlushableDeferred() && !deferredFlushTimer) {
        void flushDeferredPrompts();
      }
    }
  }

  const freshStats = (): AcpTurnStats => ({
    contextUsed: undefined,
    contextWindow: undefined,
    totalInput: 0,
    totalOutput: 0,
    totalCacheRead: 0,
    settledPrompts: 0,
    allPromptsReportedTokens: true,
    allPromptsReportedCache: true,
    highestSettledId: 0,
    outcome: undefined,
  });
  let stats = freshStats();

  const cleanText = (text: string) => (redact ? redact(text) : text);

  const flushThought = () => {
    if (!thoughtDraft || options.verification) {
      thoughtDraft = '';
      return;
    }
    const safe = cleanText(thoughtDraft).trim();
    thoughtDraft = '';
    if (!safe) return;
    events.details.message(`thought:${++msgSeq}`, 'assistant', '', safe);
  };

  const flushAssistant = () => {
    flushThought();
    if (!assistantDraft) return;
    const safe = cleanText(assistantDraft);
    lastAssistantText = safe;
    events.details.message(`assistant:${++msgSeq}`, 'assistant', safe);
    assistantDraft = '';
  };

  const settleOpenTools = (state: CliEndState) => {
    for (const [callId, entry] of trackedTools) {
      settledToolIds.add(callId);
      if (state === 'completed') {
        events.details.toolEnd(callId, entry.name, lastAssistantText || 'Awaiting parent response', false, {
          synthetic: true,
          args: entry.rawInput ? (sanitizeAcpToolOutput(entry.rawInput, redact) as Record<string, unknown>) : undefined,
        });
      }
    }
    trackedTools.clear();
  };

  const buildTurnUsage = () => buildAcpTurnUsage(stats, inFlightPrompts);

  function settlePrompt(
    turnId: string,
    rpcId: number,
    reply:
      | { result?: AcpPromptResult }
      | { error: unknown; interrupted: boolean; retryContext?: { seq: number; wireText: string; waitRetries: number } },
  ) {
    inFlightPrompts = Math.max(0, inFlightPrompts - 1);
    if (events.active !== turnId) return;
    if (
      'error' in reply &&
      !reply.interrupted &&
      !stopping &&
      !proc.ended &&
      reply.retryContext &&
      isAcpPermissionWaitPromptError(reply.error)
    ) {
      const stillHasRunningPrompt = inFlightPrompts > 0;
      const canRetryNow = reply.retryContext.waitRetries < ACP_PERMISSION_WAIT_MAX_RETRIES;
      if (stillHasRunningPrompt || pendingPermissionIds.size > 0 || canRetryNow) {
        const parked = stillHasRunningPrompt && !canRetryNow && pendingPermissionIds.size === 0;
        insertDeferredPromptOrdered(deferredPrompts, {
          seq: reply.retryContext.seq,
          turnId,
          wireText: reply.retryContext.wireText,
          waitRetries:
            stillHasRunningPrompt && pendingPermissionIds.size > 0
              ? reply.retryContext.waitRetries
              : reply.retryContext.waitRetries + 1,
          parked,
        });
        if (pendingPermissionIds.size === 0 && !parked && canRetryNow) {
          const delayMs = ACP_PERMISSION_WAIT_RETRY_DELAYS_MS[
            Math.min(reply.retryContext.waitRetries, ACP_PERMISSION_WAIT_RETRY_DELAYS_MS.length - 1)
          ]!;
          scheduleDeferredFlush(delayMs);
        }
        return;
      }
    }
    stats.settledPrompts++;
    const usage = 'error' in reply ? undefined : reply.result?.usage;
    if (usage && tokenCount(usage.inputTokens) && tokenCount(usage.outputTokens)) {
      const cacheRead = tokenCount(usage.cachedReadTokens) ? usage.cachedReadTokens : undefined;
      stats.totalInput += usage.inputTokens + (cacheRead ?? 0);
      stats.totalOutput += usage.outputTokens;
      if (cacheRead !== undefined) stats.totalCacheRead += cacheRead;
      else stats.allPromptsReportedCache = false;
    } else {
      stats.allPromptsReportedTokens = false;
      stats.allPromptsReportedCache = false;
    }
    if (rpcId >= stats.highestSettledId) {
      stats.highestSettledId = rpcId;
      if ('error' in reply) {
        stats.outcome = reply.interrupted
          ? { state: 'interrupted' }
          : { state: 'failed', error: normalizeAcpAuthError(reply.error, displayName, isAntigravity, redact).message };
      } else {
        const stopReason = reply.result?.stopReason;
        const state =
          stopping || stopReason === 'cancelled'
            ? 'interrupted'
            : stopReason === 'refusal' || stopReason === 'error'
              ? 'failed'
              : 'completed';
        stats.outcome = { state, stopReason };
      }
    }
    if (inFlightPrompts > 0) return;
    if (!stopping && !proc.ended && deferredPrompts.length > 0) {
      // No prompt is still running in the CLI; release any orphaned permission wait without closing events.permissions.open.
      for (const pid of [...pendingPermissionIds]) {
        events.permissions.cancel(pid);
        pendingPermissionIds.delete(pid);
      }
      unparkDeferredPrompts();
      scheduleDeferredFlush(0);
      return;
    }
    flushAssistant();
    const outcome = stats.outcome;
    const state: CliEndState = stopping ? 'interrupted' : (outcome?.state ?? 'completed');
    const replyText =
      state === 'interrupted'
        ? `${displayName} turn interrupted`
        : outcome?.error
          ? outcome.error
          : lastAssistantText || (options.verification && state === 'completed' ? '' : `${displayName} turn ${outcome?.stopReason ?? state}`);
    settleOpenTools(state);
    events.end(turnId, state, cleanText(replyText), buildTurnUsage());
  }

  function endSessionTurn(state: CliEndState, text: string) {
    clearDeferredPrompts();
    pendingPermissionIds.clear();
    if (!events.active) return;
    settleOpenTools(state);
    events.end(events.active, state, cleanText(text), buildTurnUsage());
    inFlightPrompts = 0;
  }

  const request = async <T>(method: string, reqParams: unknown, timeoutMs?: number) => {
    const id = ++nextId;
    try {
      return await proc.request<T>(id, { jsonrpc: '2.0', id, method, params: reqParams }, `${displayName} ${method}`, timeoutMs);
    } catch (error) {
      throw normalizeAcpAuthError(error, displayName, isAntigravity, redact);
    }
  };

  proc.onExit = (error) => {
    clearDeferredPrompts();
    pendingPermissionIds.clear();
    flushAssistant();
    if (events.active) {
      endSessionTurn(
        stopping ? 'interrupted' : 'failed',
        stopping
          ? normalizeAcpAuthError(error, displayName, isAntigravity, redact).message
          : formatAcpUnexpectedExitError(error, displayName, isAntigravity, redact).message,
      );
    }
  };

  proc.onMessage = ({ id, method, params: msgParams, result, error }) => {
    if (!method) {
      proc.resolve(id, result, error);
      return;
    }
    if (id !== undefined) {
      if (method === 'session/request_permission') {
        const rawCall = (msgParams?.toolCall ?? {}) as {
          toolCallId?: string;
          name?: string;
          toolName?: string;
          title?: string;
          kind?: string;
          rawInput?: unknown;
          locations?: { path?: string }[];
        };
        const opts = (Array.isArray(msgParams?.options) ? msgParams.options : []) as {
          optionId?: string;
          kind?: string;
          name?: string;
        }[];
        const optionId = (kind: string) => {
          const found = opts.find((option) => option.kind === kind)?.optionId;
          return found && opts.filter((option) => option.optionId === found).length === 1 ? found : undefined;
        };
        const allow = optionId('allow_once');
        const reject = optionId('reject_once');
        const reply = (selectedId?: string): Promise<void> => {
          const outcome = selectedId ? { outcome: 'selected', optionId: selectedId } : { outcome: 'cancelled' };
          if (!proc.ended) {
            return proc.write({ jsonrpc: '2.0', id, result: { outcome } }).catch(console.error);
          }
          return Promise.resolve();
        };
        const call = rawCall.toolCallId;
        if (
          options.verification ||
          !sessionId ||
          msgParams?.sessionId !== sessionId ||
          !events.active ||
          !events.permissions.open ||
          !call ||
          settledToolIds.has(call)
        ) {
          reply(reject);
          return;
        }
        const cached = trackedTools.get(call);
        const title = rawCall.title ?? cached?.title;
        if (call.startsWith('interaction_')) {
          reply();
          events.report(
            `question:${call}:${id}`,
            cleanText(
              formatDetails(`${displayName} requested user input.`, {
                question: title || 'Choose an option',
                options: opts.map((o) => o.name || o.optionId),
              }),
            ),
          );
          return;
        }
        const kind = rawCall.kind ?? cached?.kind;
        const names = [rawCall.name, rawCall.toolName, cached?.explicitName].filter((v): v is string => !!v);
        const name = names[0] ?? normalizeAcpToolName(title, kind);
        const fromRequest = rawCall.rawInput;
        const rawInput = {
          ...cached?.rawInput,
          ...(fromRequest && typeof fromRequest === 'object' && !Array.isArray(fromRequest) ? fromRequest : {}),
        };
        const locations = (rawCall.locations ?? cached?.locations ?? [])
          .map((loc) => loc.path)
          .filter(Boolean);
        const target = actionTarget(rawInput);
        const path = target.Path ?? target.path ?? target.file_path;
        const cleanTitle = typeof title === 'string' && title.trim() ? title.trim() : undefined;
        const summary = {
          kind,
          ...(cleanTitle ? { title: cleanTitle } : {}),
          input: target,
          ...(locations.length && !(locations.length === 1 && locations[0] === path) ? { locations } : {}),
        };
        const report = (allowed: boolean, reason: string) =>
          events.report(
            `request:${call}:${id}`,
            cleanText(
              formatDetails(`${displayName} ${allowed ? 'allowed' : 'declined'} ${name ?? 'action'}.`, {
                ...summary,
                decision: reason,
              }),
            ),
          );
        const titles = [rawCall.title, cached?.title]
          .filter((v): v is string => !!v)
          .map((t) => t.replace(/\?$/, ''));
        const conflicting =
          names.some((n) => n !== name) ||
          (rawCall.kind && cached?.kind && rawCall.kind !== cached.kind) ||
          (fromRequest != null && (typeof fromRequest !== 'object' || Array.isArray(fromRequest))) ||
          (cached?.rawInput &&
            fromRequest &&
            Object.entries(fromRequest).some(
              ([key, value]) => key in cached.rawInput! && !isDeepStrictEqual(cached.rawInput![key], value),
            ));
        if (!allow || !name || conflicting) {
          reply(reject);
          report(false, 'Missing single-use decision or unambiguous tool identity.');
          return;
        }
        const hostedTool = identifyHostedAcpTool(hosted, names, titles, kind, rawInput, {
          allowGenericMcpNaming: !isAntigravity,
        });
        if (hostedTool !== 'ordinary') {
          reply(hostedTool === 'bound' ? allow : reject);
          if (hostedTool === 'conflict') report(false, 'Conflicting host tool identity.');
          return;
        }
        if (options.prohibitNativeSubagents && isNativeSubagentToolName(name)) {
          reply(reject);
          report(false, 'Native subagents are disabled for Crewden main agents. Use `delegate_worker` instead.');
          return;
        }
        const hasTarget =
          locations.length || Object.keys(target).some((key) => !['reason', 'type', 'toolSummary'].includes(key));
        if (!Object.keys(rawInput).length || !hasTarget) {
          reply(reject);
          report(false, 'Missing target or tool arguments.');
          return;
        }
        pendingPermissionIds.add(id);
        events.permissions.request(
          id,
          call,
          {
            name,
            input: { ...rawCall, title, kind, rawInput, locations },
            summary,
          },
          (decision) => {
            const writePromise = reply(decision.allow ? allow : reject);
            if (!decision.allow || decision.report) report(decision.allow, decision.reason);
            void writePromise.finally(() => {
              pendingPermissionIds.delete(id);
              if (!stopping && !proc.ended && pendingPermissionIds.size === 0 && deferredPrompts.length > 0) {
                unparkDeferredPrompts();
                scheduleDeferredFlush(0);
              }
            });
          },
        );
        return;
      }
      void proc
        .write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported worker host request' } })
        .catch(console.error);
      return;
    }
    if (method === '$/cancelRequest' && (!msgParams?.sessionId || msgParams.sessionId === sessionId)) {
      events.permissions.cancel(msgParams.id);
    }
    if (method !== 'session/update' || !sessionId || msgParams?.sessionId !== sessionId) return;
    const upd = msgParams?.update;
    if (!upd || typeof upd !== 'object') return;
    if (upd.sessionUpdate === 'config_option_update') {
      const updatedModel = extractUpdatedAcpModel(upd);
      if (updatedModel) {
        model = updatedModel;
        events.details.model = model;
      }
    }
    if (!events.active) return;
    switch (upd.sessionUpdate) {
      case 'agent_thought_chunk': {
        // Capture ACP reasoning strictly for normal Work observability (never verification or chat replyText), matching T3 Code.
        if (options.verification) break;
        const chunk = upd.content?.text;
        if (typeof chunk === 'string' && chunk.length > 0) {
          thoughtDraft += chunk;
          if (options.streamPartial !== false) {
            options.onReasoningDelta?.(events.active, cleanText(chunk));
          }
        }
        break;
      }
      case 'agent_message_chunk': {
        flushThought();
        const chunk = upd.content?.text;
        if (typeof chunk === 'string' && chunk.length > 0) {
          assistantDraft += chunk;
          if (options.streamPartial !== false) {
            options.onStreamDelta?.(events.active, cleanText(chunk));
          }
        }
        break;
      }
      case 'tool_call':
      case 'tool_call_update': {
        const callId = typeof upd.toolCallId === 'string' ? upd.toolCallId : undefined;
        if (!callId || settledToolIds.has(callId)) break;
        flushAssistant();
        const prev = trackedTools.get(callId);
        const { entry, changed } = mergeTrackedAcpToolUpdate(prev, upd, isDeepStrictEqual);
        if (changed) events.permissions.cancelCall(callId);
        trackedTools.set(callId, entry);
        const safeInput = entry.rawInput
          ? (sanitizeAcpToolOutput(entry.rawInput, redact) as Record<string, unknown>)
          : undefined;
        if (!prev) events.details.toolStart(callId, entry.name, safeInput);
        if (upd.status === 'completed' || upd.status === 'failed' || upd.status === 'cancelled') {
          const rawOut = upd.content !== undefined ? upd.content : upd.rawOutput;
          events.details.toolEnd(callId, entry.name, sanitizeAcpToolOutput(rawOut, redact), upd.status !== 'completed', {
            reason: upd.status === 'cancelled' ? 'interrupted' : undefined,
            synthetic: upd.status === 'cancelled',
            exitCode: (upd.rawOutput as { exitCode?: number } | undefined)?.exitCode,
            args: safeInput,
          });
          events.permissions.cancelCall(callId);
          trackedTools.delete(callId);
          settledToolIds.add(callId);
        }
        break;
      }
      case 'usage_update': {
        if (tokenCount(upd.used)) stats.contextUsed = upd.used;
        if (tokenCount(upd.size) && upd.size > 0) stats.contextWindow = upd.size;
        break;
      }
    }
  };

  try {
    const initialized = await request<{
      agentCapabilities?: {
        loadSession?: boolean;
        sessionCapabilities?: { resume?: unknown };
        _meta?: { antigravity?: { systemPrompt?: { append?: boolean } } };
      };
    }>('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'nano_worker', title: 'Crewden worker', version: '1' },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    });
    supportsAppend =
      isAntigravity && initialized?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true;
    const mcpServers = buildAcpMcpServers(hosted);
    const meta = supportsAppend
      ? { _meta: { antigravity: { systemPrompt: { append: options.instructions } } } }
      : {};
    let setup: AcpSessionSetup;
    if (options.sessionId) {
      const restore = { sessionId: options.sessionId, cwd: options.cwd, mcpServers, ...meta };
      const capabilities = initialized?.agentCapabilities;
      const methods = [
        ...(capabilities?.sessionCapabilities?.resume ? ['session/resume'] : []),
        ...(capabilities?.loadSession ? ['session/load'] : []),
      ];
      let restored: AcpSessionSetup | undefined;
      for (const method of methods) {
        try {
          const loaded = await request<AcpSessionSetup>(method, restore);
          if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded))
            throw new Error(`${displayName} returned a malformed ${method} response`);
          // ACP restore responses omit the ID. Keep any explicit echo for the identity check below.
          restored = { sessionId: options.sessionId, ...loaded };
          break;
        } catch (error) {
          // Only a missing method permits a second protocol choice. Auth, network and model failures stand.
          if ((error as { code?: unknown }).code !== -32601) throw error;
        }
      }
      if (!restored) throw new Error(`${displayName} does not support session/resume or session/load`);
      setup = restored;
    } else {
      const configuredTimeout = params.sessionNewTimeoutMs ?? options.sessionNewTimeoutMs;
      const sessionNewTimeoutMs =
        typeof configuredTimeout === 'number' && Number.isFinite(configuredTimeout) && configuredTimeout > 0
          ? configuredTimeout
          : ACP_SESSION_NEW_TIMEOUT_MS;
      try {
        setup = await request<AcpSessionSetup>('session/new', {
          cwd: options.cwd,
          mcpServers,
          ...meta,
        }, sessionNewTimeoutMs);
      } catch (error) {
        if (
          !options.signal?.aborted &&
          error instanceof Error &&
          error.message === `Timed out waiting for ${displayName} session/new`
        ) {
          throw new AcpSessionNewTimeoutError(error);
        }
        throw error;
      }
      if (!setup?.sessionId) throw new Error(`${displayName} returned an empty session id`);
    }
    if (!setup?.sessionId || (options.sessionId && setup.sessionId !== options.sessionId))
      throw new Error(`${displayName} returned a different or empty session id`);
    sessionId = setup.sessionId;
    if (mode) {
      assertAcpModeSupported(setup, mode, isAntigravity, displayName);
      await request('session/set_mode', { sessionId, modeId: mode });
    }
    const config = extractAcpConfigOptions(setup);
    const { effortConfigOption, selectedModel, observedModels } = config;
    const current = typeof selectedModel === 'string' && selectedModel ? selectedModel : undefined;
    if (observedModels.length > 0) options.onModelsObserved?.(observedModels, current ?? null);
    const change = acpModelChange(config, options.model);
    if (change) await request('session/set_config_option', { sessionId, ...change });
    model = change?.value ?? current ?? model;
    if (model) events.details.model = model;
    if (options.reasoningEffort && (change || options.reasoningEffort !== effortConfigOption?.currentValue)) {
      const configId =
        typeof effortConfigOption?.id === 'string' && effortConfigOption.id
          ? effortConfigOption.id
          : 'thought_level';
      await request('session/set_config_option', { sessionId, configId, value: options.reasoningEffort });
    }
  } catch (error) {
    await proc.close();
    throw error;
  }

  return {
    get ended() { return proc.ended; },
    sessionId,
    async send(text: string): Promise<string | void> {
      if (isAntigravity && Buffer.byteLength(text, 'utf8') > ANTIGRAVITY_MAX_INPUT_BYTES) {
        throw new Error(`Antigravity input exceeds ${ANTIGRAVITY_MAX_INPUT_BYTES}-byte limit`);
      }
      if (proc.ended) throw new Error('Worker process is closing');
      const messageId = randomUUID();
      const wireText =
        !supportsAppend && !sentInitialInstructions
          ? ((sentInitialInstructions = true), `${options.instructions}\n\n---\n\n${text}`)
          : text;
      const startsTurn = !events.active;
      if (startsTurn) {
        clearDeferredPrompts();
        pendingPermissionIds.clear();
        stats = freshStats();
        inFlightPrompts = 0;
        assistantDraft = '';
        thoughtDraft = '';
        lastAssistantText = '';
        trackedTools.clear();
        events.begin(messageId, model);
      }
      const turnId = events.active!;
      events.details.message(messageId, 'user', cleanText(text));
      const seq = ++nextPromptSeq;
      if (pendingPermissionIds.size > 0 || flushingDeferred || deferredPrompts.length > 0 || deferredFlushTimer !== undefined) {
        insertDeferredPromptOrdered(deferredPrompts, { seq, turnId, wireText, waitRetries: 0, parked: false });
        return startsTurn ? turnId : undefined;
      }
      await dispatchPrompt({ seq, turnId, wireText, waitRetries: 0 });
      return startsTurn ? turnId : undefined;
    },
    async stop() {
      clearDeferredPrompts();
      pendingPermissionIds.clear();
      events.permissions.stop();
      if (!events.active) {
        await events.finished;
        return;
      }
      if (inFlightPrompts === 0) {
        flushAssistant();
        endSessionTurn('interrupted', `${displayName} turn interrupted`);
        await events.finished;
        return;
      }
      const finished = events.finished;
      stopping = true;
      try {
        await proc.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
        await acknowledged(finished, `${displayName} turn to stop`);
      } finally {
        stopping = false;
      }
    },
    async close() {
      clearDeferredPrompts();
      pendingPermissionIds.clear();
      events.permissions.stop();
      await proc.close();
      endSessionTurn('interrupted', 'Worker session closed');
      await events.finished;
    },
  };
}
