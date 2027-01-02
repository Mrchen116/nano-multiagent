import type { WorkerModelOption, WorkUsage } from '@nano/product-contracts';
import { CliAckTimeoutError } from './cli-process.js';
import type { HostedMcpServerSpec } from './worker-permissions.js';

const ACP_MAX_TOOL_TEXT = 16_000;

export const ANTIGRAVITY_STARTUP_MAX_ATTEMPTS = 3;
export const ANTIGRAVITY_STARTUP_RETRY_DELAYS_MS = [200, 400] as const;
export const ACP_SESSION_NEW_TIMEOUT_MS = 60_000;
export const ACP_SESSION_NEW_TIMEOUT_MAX_RETRIES = 0;
export const ACP_DREAMING_SESSION_NEW_TIMEOUT_MS = 90_000;
export const ACP_DREAMING_SESSION_NEW_MAX_RETRIES = 1;
export const ACP_PERMISSION_WAIT_RETRY_DELAYS_MS = [150, 300, 600, 1_200] as const;
export const ACP_PERMISSION_WAIT_MAX_RETRIES = ACP_PERMISSION_WAIT_RETRY_DELAYS_MS.length;

export interface DeferredAcpPrompt {
  seq: number;
  turnId: string;
  wireText: string;
  waitRetries: number;
  parked: boolean;
}

export interface AcpTurnStats {
  contextUsed?: number;
  contextWindow?: number;
  totalInput: number;
  totalOutput: number;
  totalCacheRead: number;
  settledPrompts: number;
  allPromptsReportedTokens: boolean;
  allPromptsReportedCache: boolean;
  highestSettledId: number;
  outcome?: { state: 'completed' | 'failed' | 'interrupted'; stopReason?: string; error?: string };
}

export interface AcpConfigOptionEntry {
  id?: string;
  category?: string;
  currentValue?: unknown;
  options?: unknown[];
}

export interface AcpSessionSetup {
  models?: { currentModelId?: string };
  sessionId?: string;
  modes?: { currentModeId?: string; availableModes?: { id?: string }[] };
  configOptions?: AcpConfigOptionEntry[];
}

export interface AcpObservedConfigOptions {
  modelConfigOption?: AcpConfigOptionEntry;
  effortConfigOption?: AcpConfigOptionEntry;
  selectedModel: unknown;
  observedModels: WorkerModelOption[];
}

/** Sentinel error signaling Antigravity returned a degraded session setup missing its required mode. */
export class AntigravityDegradedStartupError extends Error {
  constructor(readonly availableModes: readonly { id?: string }[] | undefined) {
    super('Antigravity CLI startup omitted the requested permission mode');
    this.name = 'AntigravityDegradedStartupError';
  }
}

/** Sentinel error signaling ACP `session/new` timed out during startup and may be retried cleanly. */
export class AcpSessionNewTimeoutError extends Error {
  constructor(readonly causeError: Error) {
    super(causeError.message);
    this.name = 'AcpSessionNewTimeoutError';
  }
}

export function formatDetails(subject: string, fields: Record<string, unknown>): string {
  return `${subject} ${JSON.stringify(Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null)))}`;
}

export function normalizeAcpToolName(title?: string, kind?: string): string | undefined {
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

export function sanitizeAcpToolOutput(value: unknown, redact?: (text: string) => string): unknown {
  if (typeof value === 'string') {
    if (/^data:image\//i.test(value)) return '[image omitted]';
    const clean = redact ? redact(value) : value;
    return clean.length > ACP_MAX_TOOL_TEXT ? `${clean.slice(0, ACP_MAX_TOOL_TEXT)}…` : clean;
  }
  if (Array.isArray(value)) return value.map((item) => sanitizeAcpToolOutput(item, redact));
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

export function normalizeAcpAuthError(
  error: unknown,
  displayName: string,
  isAntigravity: boolean,
  redact?: (text: string) => string,
): Error {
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
  if (error instanceof CliAckTimeoutError) {
    return message === rawMessage ? error : new CliAckTimeoutError(error.action, message);
  }
  return error instanceof Error && message === rawMessage ? error : new Error(message);
}

/** Detect ACP server rejection caused by sending a follow-up prompt while awaiting permission/question input. */
export function isAcpPermissionWaitPromptError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /waiting for a permission or question answer/i.test(message);
}

/** Enrich premature code-0 exit errors during an active turn without reclassifying them as completed. */
export function formatAcpUnexpectedExitError(
  error: unknown,
  displayName: string,
  isAntigravity: boolean,
  redact?: (text: string) => string,
): Error {
  const normalized = normalizeAcpAuthError(error, displayName, isAntigravity, redact);
  if (/\bexited \(0\)(?::|\s*$)/.test(normalized.message)) {
    return new Error(
      `${normalized.message} (process exited before completing the active turn; it may have been terminated externally)`,
    );
  }
  return normalized;
}

/** Insert a deferred prompt into the queue while preserving ascending `seq` FIFO order. */
export function insertDeferredPromptOrdered(queue: DeferredAcpPrompt[], entry: DeferredAcpPrompt): void {
  const idx = queue.findIndex((item) => item.seq > entry.seq);
  if (idx === -1) queue.push(entry);
  else queue.splice(idx, 0, entry);
}

/** Build the optional `WorkUsage` payload for an ACP turn once all in-flight prompts settle. */
export function buildAcpTurnUsage(stats: AcpTurnStats, inFlightPrompts: number): WorkUsage | null {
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
}

/** Build a diagnostic error when Antigravity still omits the required permission mode after startup retries. */
export function formatAntigravityMissingModeError(
  mode: string,
  availableModes: readonly { id?: string }[] | undefined,
  attempts: number,
): Error {
  const listed = (availableModes ?? [])
    .map((entry) => (typeof entry?.id === 'string' ? entry.id.trim() : ''))
    .filter(Boolean);
  const attemptsLabel = `${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}`;
  if (listed.length === 0) {
    return new Error(
      `Antigravity CLI did not offer ${mode} permission mode after ${attemptsLabel} (available modes: none; startup may have degraded due to transient network failure)`,
    );
  }
  return new Error(
    `Antigravity CLI did not offer ${mode} permission mode after ${attemptsLabel} (available modes: ${listed.join(', ')})`,
  );
}

/** Sleep for a bounded retry backoff while honoring caller AbortSignal cancellation immediately. */
export async function sleepWithSignal(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (delayMs <= 0) {
    signal?.throwIfAborted();
    return;
  }
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('CLI operation aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    timer.unref();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Build ACP `mcpServers` entries from hosted worker MCP launches. */
export function buildAcpMcpServers(hosted: readonly HostedMcpServerSpec[]) {
  return hosted
    .filter(({ launch }) => Boolean(launch))
    .map(({ server: name, launch }) => ({
      name,
      command: launch.command,
      args: launch.args,
      env: Object.entries(launch.env).map(([envName, value]) => ({ name: envName, value })),
    }));
}

/** Validate requested ACP permission mode against returned `availableModes`. */
export function assertAcpModeSupported(
  setup: AcpSessionSetup,
  mode: string,
  isAntigravity: boolean,
  displayName: string,
): void {
  const availableModes = setup.modes?.availableModes;
  if (isAntigravity) {
    if (!availableModes?.some((entry) => entry?.id === mode)) {
      throw new AntigravityDegradedStartupError(availableModes);
    }
    return;
  }
  if (Array.isArray(availableModes) && !availableModes.some((entry) => entry?.id === mode)) {
    const listed = availableModes.map((entry) => entry?.id).filter(Boolean).join(', ');
    throw new Error(
      `${displayName} does not support configured mode "${mode}"${listed ? ` (available: ${listed})` : ''}`,
    );
  }
}

/** Parse model and reasoning-effort options advertised in ACP `configOptions`. */
export function extractAcpConfigOptions(
  { configOptions, models }: AcpSessionSetup,
): AcpObservedConfigOptions {
  const modelConfigOption = configOptions?.find(
    (entry) => entry?.id === 'model' || entry?.category === 'model',
  );
  const effortConfigOption = configOptions?.find(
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
  // Some ACP servers report their active model only under models and have no config setter.
  const selectedModel = modelConfigOption?.currentValue ?? models?.currentModelId;
  const observedModels: WorkerModelOption[] = [];
  if (modelConfigOption && Array.isArray(modelConfigOption.options)) {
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
        observedModels.push({
          id,
          ...(name && name !== id ? { display_name: name } : {}),
          ...(id === selectedModel ? { is_default: true } : {}),
          ...(observedEfforts.length > 0 ? { reasoning_efforts: [...new Set(observedEfforts)] } : {}),
          ...(observedDefaultEffort ? { default_reasoning_effort: observedDefaultEffort } : {}),
        });
      }
    };
    flatten(modelConfigOption.options);
  }
  return { modelConfigOption, effortConfigOption, selectedModel, observedModels };
}

/** Return the model change request only when the session needs a different model. */
export function acpModelChange(config: AcpObservedConfigOptions, model?: string) {
  if (!model || model === config.selectedModel) return;
  const id = config.modelConfigOption?.id;
  return { configId: typeof id === 'string' && id ? id : 'model', value: model };
}

export interface TrackedAcpTool {
  name: string;
  explicitName?: string;
  title?: string;
  kind?: string;
  rawInput?: Record<string, unknown>;
  locations?: { path?: string }[];
}

/** Extract an updated model ID from an ACP `config_option_update` payload, if present. */
export function extractUpdatedAcpModel(upd: Record<string, unknown>): string | undefined {
  const updatedModel =
    upd.id === 'model' && typeof upd.currentValue === 'string'
      ? upd.currentValue
      : Array.isArray(upd.configOptions)
        ? upd.configOptions.find((entry: { id?: string; currentValue?: unknown }) => entry?.id === 'model')
            ?.currentValue
        : undefined;
  return typeof updatedModel === 'string' && updatedModel ? updatedModel : undefined;
}

/** Merge an incoming `tool_call`/`tool_call_update` payload with cached state and detect permission-invalidating edits. */
export function mergeTrackedAcpToolUpdate(
  prev: TrackedAcpTool | undefined,
  upd: Record<string, unknown>,
  isDeepEqual: (a: unknown, b: unknown) => boolean,
): { entry: TrackedAcpTool; changed: boolean } {
  const name =
    prev?.name ??
    (typeof upd.name === 'string' && upd.name ? upd.name : undefined) ??
    (typeof upd.toolName === 'string' && upd.toolName ? upd.toolName : undefined) ??
    normalizeAcpToolName(
      typeof upd.title === 'string' ? upd.title : undefined,
      typeof upd.kind === 'string' ? upd.kind : undefined,
    ) ??
    'tool';
  const rawInput =
    upd.rawInput !== undefined && typeof upd.rawInput === 'object' && upd.rawInput !== null
      ? { ...prev?.rawInput, ...(upd.rawInput as Record<string, unknown>) }
      : prev?.rawInput;
  const explicitName =
    typeof upd.name === 'string'
      ? upd.name
      : typeof upd.toolName === 'string'
        ? upd.toolName
        : prev?.explicitName;
  const entry: TrackedAcpTool = {
    name,
    explicitName,
    title: typeof upd.title === 'string' ? upd.title : prev?.title,
    kind: typeof upd.kind === 'string' ? upd.kind : prev?.kind,
    rawInput,
    locations: Array.isArray(upd.locations) ? (upd.locations as { path?: string }[]) : prev?.locations,
  };
  const changed = Boolean(
    (upd.rawInput && !isDeepEqual(prev?.rawInput, rawInput)) ||
      ((upd.name || upd.toolName) && (upd.name ?? upd.toolName) !== prev?.explicitName) ||
      (upd.kind && upd.kind !== prev?.kind) ||
      (upd.title && upd.title !== prev?.title) ||
      (upd.locations && !isDeepEqual(prev?.locations, upd.locations)),
  );
  return { entry, changed };
}
