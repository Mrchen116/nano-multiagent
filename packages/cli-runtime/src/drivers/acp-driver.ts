import { randomUUID } from 'node:crypto';
import { cliSearchPath, mergeCliEnvironment } from './cli-environment.js';
import { isDeepStrictEqual } from 'node:util';
import type { ResolvedAcpWorkerLaunchConfig, WorkerModelOption, WorkUsage } from '@nano/product-contracts';
import { CliProcess, acknowledged } from './cli-process.js';
import { hostedWorkerMcp, identifyHostedAcpTool, type WorkerMcpLaunch, type WorkerPermissionHandler } from './worker-permissions.js';
import { isNativeSubagentToolName } from './auth-probe.js';
import type { CliEndState, CliWorkerOptions, TurnEvents } from './drivers.js';

const ANTIGRAVITY_MAX_INPUT_BYTES = 185_000;
const ACP_MAX_TOOL_TEXT = 16_000;

const tokenCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function formatDetails(subject: string, fields: Record<string, unknown>) {
  return `${subject} ${JSON.stringify(Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null)))}`;
}

function normalizeAcpToolName(title?: string, kind?: string) {
  const trimmed = title?.trim();
  if (trimmed) {
    return (
      trimmed
        .replace(/^Run(?:ning)?\s+/i, '')
        .replace(/\?$/, '')
        .trim() || trimmed
    );
  }
  return typeof kind === 'string' && kind.trim() ? kind.trim() : undefined;
}

function sanitizeAcpToolOutput(value: unknown, redact?: (text: string) => string): unknown {
  if (typeof value === 'string') {
    if (/^data:image\//i.test(value)) return '[image omitted]';
    const clean = redact ? redact(value) : value;
    return clean.length > ACP_MAX_TOOL_TEXT ? `${clean.slice(0, ACP_MAX_TOOL_TEXT)}…` : clean;
  }
  if (Array.isArray(value)) return value.map(item => sanitizeAcpToolOutput(item, redact));
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.type === 'content' && record.content !== undefined) {
      return sanitizeAcpToolOutput(record.content, redact);
    }
    if (record.type === 'image') return { type: 'image', omitted: true };
    return Object.fromEntries(
      Object.entries(record).map(([key, item]) => [
        key,
        key === 'data' && typeof record.mimeType === 'string' && record.mimeType.startsWith('image/')
          ? '[image omitted]'
          : sanitizeAcpToolOutput(item, redact),
      ]),
    );
  }
  return value;
}

function normalizeAcpAuthError(error: unknown, displayName: string, isAntigravity: boolean, redact?: (text: string) => string): Error {
  const code = (error as { code?: unknown } | null)?.code;
  const rawMessage = error instanceof Error ? error.message : String(error);
  const message = redact ? redact(rawMessage) : rawMessage;
  if (
    code === -32000 ||
    /No browser is available here|not logged in|not signed in|sign in|unauthorized|authentication required|invalid api key/i.test(
      message,
    )
  ) {
    return new Error(
      isAntigravity
        ? `Antigravity CLI is not signed in on this machine: ${message}`
        : `${displayName} is not signed in or authentication failed on this node (complete login in the node terminal or verify custom env): ${message}`,
    );
  }
  return error instanceof Error && message === rawMessage ? error : new Error(message);
}

interface AcpPromptResult {
  stopReason?: string;
  usage?: {
    inputTokens?: unknown;
    outputTokens?: unknown;
    cachedReadTokens?: unknown;
  };
}

interface TrackedAcpTool {
  name: string;
  explicitName?: string;
  title?: string;
  kind?: string;
  rawInput?: Record<string, unknown>;
  locations?: { path?: string }[];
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
}

/** Shared ACP v1 stdio JSON-RPC worker runtime used by built-in Antigravity and local custom `acp:<slug>` engines. */
export async function runAcpV1Worker(params: AcpV1DriverParams) {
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

  const hosted = hostedWorkerMcp(
    options.mcp,
    options.computer,
    options.plugins,
    options.thread,
    options.hostMcp,
  );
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

  const freshStats = () => ({
    contextUsed: undefined as number | undefined,
    contextWindow: undefined as number | undefined,
    totalInput: 0,
    totalOutput: 0,
    totalCacheRead: 0,
    settledPrompts: 0,
    allPromptsReportedTokens: true,
    allPromptsReportedCache: true,
    highestSettledId: 0,
    outcome: undefined as { state: CliEndState; stopReason?: string; error?: string } | undefined,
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
          args: entry.rawInput ? (sanitizeAcpToolOutput(entry.rawInput, redact) as Record<string, unknown>) : undefined,
        });
      }
    }
    trackedTools.clear();
  };

  const buildTurnUsage = (): WorkUsage | null => {
    const out: WorkUsage = {};
    if (stats.contextUsed !== undefined) out.context_used = stats.contextUsed;
    if (stats.contextWindow !== undefined) out.context_window = stats.contextWindow;
    if (inFlightPrompts === 0 && stats.settledPrompts > 0 && stats.allPromptsReportedTokens) {
      out.output = stats.totalOutput;
      out.total_tokens = stats.totalInput + stats.totalOutput;
      if (stats.allPromptsReportedCache) {
        out.cache_read_tokens = stats.totalCacheRead;
        out.cache_total_input_tokens = stats.totalInput;
      }
    }
    return Object.keys(out).length > 0 ? out : null;
  };

  function settlePrompt(
    turnId: string,
    rpcId: number,
    reply: { result?: AcpPromptResult } | { error: unknown; interrupted: boolean },
  ) {
    inFlightPrompts = Math.max(0, inFlightPrompts - 1);
    if (events.active !== turnId) return;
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
    if (!events.active) return;
    settleOpenTools(state);
    events.end(events.active, state, cleanText(text), buildTurnUsage());
    inFlightPrompts = 0;
  }

  const request = async <T>(method: string, reqParams: unknown) => {
    const id = ++nextId;
    try {
      return await proc.request<T>(id, { jsonrpc: '2.0', id, method, params: reqParams }, `${displayName} ${method}`);
    } catch (error) {
      throw normalizeAcpAuthError(error, displayName, isAntigravity, redact);
    }
  };

  proc.onExit = (error) => {
    flushAssistant();
    if (events.active) {
      endSessionTurn(
        stopping ? 'interrupted' : 'failed',
        normalizeAcpAuthError(error, displayName, isAntigravity, redact).message,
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
        const reply = (selectedId?: string) => {
          const outcome = selectedId ? { outcome: 'selected', optionId: selectedId } : { outcome: 'cancelled' };
          if (!proc.ended) void proc.write({ jsonrpc: '2.0', id, result: { outcome } }).catch(console.error);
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
        const summary = {
          kind,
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
          report(false, 'Native subagents are disabled for Nano main agents. Use `delegate_worker` instead.');
          return;
        }
        const hasTarget =
          locations.length || Object.keys(target).some((key) => !['reason', 'type', 'toolSummary'].includes(key));
        if (!Object.keys(rawInput).length || !hasTarget) {
          reply(reject);
          report(false, 'Missing target or tool arguments.');
          return;
        }
        events.permissions.request(
          id,
          call,
          {
            name,
            input: { ...rawCall, title, kind, rawInput, locations },
            summary,
          },
          (decision) => {
            reply(decision.allow ? allow : reject);
            if (!decision.allow || decision.report) report(decision.allow, decision.reason);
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
      const updatedModel =
        upd.id === 'model' && typeof upd.currentValue === 'string'
          ? upd.currentValue
          : Array.isArray(upd.configOptions)
            ? upd.configOptions.find((entry: { id?: string; currentValue?: unknown }) => entry?.id === 'model')
                ?.currentValue
            : undefined;
      if (typeof updatedModel === 'string' && updatedModel) {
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
        const name =
          prev?.name ??
          (typeof upd.name === 'string' && upd.name ? upd.name : undefined) ??
          (typeof upd.toolName === 'string' && upd.toolName ? upd.toolName : undefined) ??
          normalizeAcpToolName(upd.title, upd.kind) ??
          'tool';
        const rawInput =
          upd.rawInput !== undefined && typeof upd.rawInput === 'object' && upd.rawInput !== null
            ? { ...prev?.rawInput, ...upd.rawInput }
            : prev?.rawInput;
        const entry: TrackedAcpTool = {
          name,
          explicitName: upd.name ?? upd.toolName ?? prev?.explicitName,
          title: typeof upd.title === 'string' ? upd.title : prev?.title,
          kind: typeof upd.kind === 'string' ? upd.kind : prev?.kind,
          rawInput,
          locations: Array.isArray(upd.locations) ? upd.locations : prev?.locations,
        };
        if (
          (upd.rawInput && !isDeepStrictEqual(prev?.rawInput, rawInput)) ||
          ((upd.name || upd.toolName) && (upd.name ?? upd.toolName) !== prev?.explicitName) ||
          (upd.kind && upd.kind !== prev?.kind) ||
          (upd.title && upd.title !== prev?.title) ||
          (upd.locations && !isDeepStrictEqual(prev?.locations, upd.locations))
        ) {
          events.permissions.cancelCall(callId);
        }
        trackedTools.set(callId, entry);
        const safeInput = rawInput ? (sanitizeAcpToolOutput(rawInput, redact) as Record<string, unknown>) : undefined;
        if (!prev) events.details.toolStart(callId, name, safeInput);
        if (upd.status === 'completed' || upd.status === 'failed' || upd.status === 'cancelled') {
          const rawOut = upd.content !== undefined ? upd.content : upd.rawOutput;
          events.details.toolEnd(callId, name, sanitizeAcpToolOutput(rawOut, redact), upd.status !== 'completed', {
            reason: upd.status === 'cancelled' ? 'interrupted' : undefined,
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
      clientInfo: { name: 'nano_worker', title: 'Nano worker', version: '1' },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    });
    supportsAppend =
      isAntigravity && initialized?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true;
    const mcpServers = hosted
      .filter(({ launch }) => Boolean(launch))
      .map(({ server: name, launch }) => ({
        name,
        command: launch.command,
        args: launch.args,
        env: Object.entries(launch.env).map(([envName, value]) => ({ name: envName, value })),
      }));
    const meta = supportsAppend
      ? { _meta: { antigravity: { systemPrompt: { append: options.instructions } } } }
      : {};
    type SessionSetup = {
      sessionId?: string;
      modes?: { currentModeId?: string; availableModes?: { id?: string }[] };
      configOptions?: { id?: string; category?: string; currentValue?: unknown; options?: unknown[] }[];
    };
    let setup: SessionSetup;
    if (options.sessionId) {
      const restore = { sessionId: options.sessionId, cwd: options.cwd, mcpServers, ...meta };
      const capabilities = initialized?.agentCapabilities;
      const methods = [
        ...(capabilities?.sessionCapabilities?.resume ? ['session/resume'] : []),
        ...(capabilities?.loadSession ? ['session/load'] : []),
      ];
      let restored: SessionSetup | undefined;
      for (const method of methods) {
        try {
          const loaded = await request<SessionSetup>(method, restore);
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
      setup = await request<SessionSetup>('session/new', {
        cwd: options.cwd,
        mcpServers,
        ...meta,
      });
      if (!setup?.sessionId) throw new Error(`${displayName} returned an empty session id`);
    }
    if (!setup?.sessionId || (options.sessionId && setup.sessionId !== options.sessionId))
      throw new Error(`${displayName} returned a different or empty session id`);
    sessionId = setup.sessionId;
    if (mode) {
      const availableModes = setup.modes?.availableModes;
      if (isAntigravity) {
        if (!availableModes?.some((entry) => entry?.id === mode)) {
          throw new Error(`Antigravity CLI does not offer ${mode} permission mode`);
        }
      } else if (Array.isArray(availableModes) && !availableModes.some((entry) => entry?.id === mode)) {
        const listed = availableModes.map((entry) => entry?.id).filter(Boolean).join(', ');
        throw new Error(
          `${displayName} does not support configured mode "${mode}"${listed ? ` (available: ${listed})` : ''}`,
        );
      }
      await request('session/set_mode', { sessionId, modeId: mode });
    }
    const modelConfigOption = setup.configOptions?.find(
      (entry) => entry?.id === 'model' || entry?.category === 'model',
    );
    const effortConfigOption = setup.configOptions?.find(
      (entry) =>
        entry?.id === 'thought_level' || entry?.category === 'thought_level' || entry?.id === 'reasoning_effort',
    );
    const observedEfforts: string[] = [];
    if (effortConfigOption && Array.isArray(effortConfigOption.options)) {
      const flattenEfforts = (entries: unknown[]) => {
        for (const item of entries) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          if (Array.isArray(rec.options)) {
            flattenEfforts(rec.options);
            continue;
          }
          if (typeof rec.value === 'string' && rec.value.trim()) observedEfforts.push(rec.value.trim());
        }
      };
      flattenEfforts(effortConfigOption.options);
    }
    const observedDefaultEffort =
      typeof effortConfigOption?.currentValue === 'string' && effortConfigOption.currentValue.trim()
        ? effortConfigOption.currentValue.trim()
        : undefined;
    const selectedModel = modelConfigOption?.currentValue;
    if (modelConfigOption && Array.isArray(modelConfigOption.options)) {
      const observed: WorkerModelOption[] = [];
      const flatten = (entries: unknown[]) => {
        for (const item of entries) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          if (Array.isArray(rec.options)) {
            flatten(rec.options);
            continue;
          }
          const id = typeof rec.value === 'string' ? rec.value.trim() : '';
          if (!id) continue;
          const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : undefined;
          observed.push({
            id,
            ...(name && name !== id ? { display_name: name } : {}),
            ...(id === selectedModel ? { is_default: true } : {}),
            ...(observedEfforts.length > 0 ? { reasoning_efforts: [...new Set(observedEfforts)] } : {}),
            ...(observedDefaultEffort ? { default_reasoning_effort: observedDefaultEffort } : {}),
          });
        }
      };
      flatten(modelConfigOption.options);
      if (observed.length > 0) {
        options.onModelsObserved?.(observed, typeof selectedModel === 'string' && selectedModel ? selectedModel : null);
      }
    }
    let modelSwitched = false;
    if (options.model) {
      if (options.model !== selectedModel) {
        const modelConfigId =
          typeof modelConfigOption?.id === 'string' && modelConfigOption.id ? modelConfigOption.id : 'model';
        await request('session/set_config_option', { sessionId, configId: modelConfigId, value: options.model });
        modelSwitched = true;
      }
      model = options.model;
      events.details.model = model;
    } else if (typeof selectedModel === 'string' && selectedModel) {
      model = selectedModel;
      events.details.model = model;
    }
    if (options.reasoningEffort && (modelSwitched || options.reasoningEffort !== effortConfigOption?.currentValue)) {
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
      const rpcId = ++nextId;
      inFlightPrompts++;
      try {
        const { response } = await proc.sendRequest<AcpPromptResult>(rpcId, {
          jsonrpc: '2.0',
          id: rpcId,
          method: 'session/prompt',
          params: { sessionId, prompt: [{ type: 'text', text: wireText }] },
        });
        void response.then(
          (result) => settlePrompt(turnId, rpcId, { result }),
          (error) => settlePrompt(turnId, rpcId, { error, interrupted: stopping }),
        );
      } catch (error) {
        settlePrompt(turnId, rpcId, { error, interrupted: false });
        throw error;
      }
      return startsTurn ? turnId : undefined;
    },
    async stop() {
      events.permissions.stop();
      if (!events.active) {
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
      events.permissions.stop();
      await proc.close();
      endSessionTurn('interrupted', 'Worker session closed');
      await events.finished;
    },
  };
}
