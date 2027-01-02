/** Zero-token local CLI model probing, disk cache persistence, and catalog projection. */

import { rejectSecretEcho } from './node-secrets.js';
import { type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import {
  CLAUDE_MODE_PRESETS,
  CODEX_MODE_PRESETS,
  DSH_MODE_PRESETS,
  MAX_CUSTOM_ACP_MODES,
  MAX_CUSTOM_ACP_MODE_DESCRIPTION_CHARS,
  cliWorkerRuntimes,
  compareWorkerRuntimes,
  defaultModeForBuiltinRuntime,
  inferRuntimeModeRiskTier,
  isCustomAcpWorkerRuntime,
  normalizeCustomAcpWorkerProbe,
  normalizeNodeWorkerRuntimes,
  type AcpDraftProbeOutcome,
  type AcpProbeOutcomeKind,
  type CliAuthStatus,
  type CliUnreadyReason,
  type CustomAcpModeOption,
  type CustomAcpWorkerProbeInput,
  type CustomAcpWorkerProbeResult,
  type CustomAcpWorkerRuntime,
  type CustomAcpWorkerUpsertInput,
  type DesktopWorkerProbeItem,
  type RegisteredDshModelDescriptor,
  type ResolvedAcpWorkerLaunchConfig,
  type RuntimeModeOption,
  type RuntimeModeRiskTier,
  type WorkerModelOption,
  type WorkerModelProbeStatus,
  type WorkerRuntime,
  type WorkerRuntimeCatalogItem,
} from '@nano/product-contracts';
import {
  cliSearchPath,
  mergeCliEnvironment, resolveWorkerExecutable,
  DEFAULT_CLI_AUTH_PROBE_TIMEOUT_MS,
  probeCliAuthStatus,
  spawnWindowsSafe,
  type CliAuthProbeOutcome,
} from '@nano/cli-runtime';
import { SecretRedactionRegistry, terminateRuntimeTree } from '@nano/dsh-integration/client';
import { buildServicePath, configuredWorkerPath } from './service-path.js';
import { atomicPrivate } from './lifecycle.js';
import { acpWorkerConfigFingerprint, type NodeConfigurationFile, type StoredAcpWorkerConfig } from './configuration.js';
import { effectiveDshProvider, resolveModelReasoning } from './providers.js';

export const DEFAULT_CLI_MODEL_PROBE_TIMEOUT_MS = 8_000;
// ACP session creation includes cold engine startup, not just a model-list RPC.
export const DEFAULT_ACP_MODEL_PROBE_TIMEOUT_MS = 30_000;

export type { AcpProbeOutcomeKind };

export interface CachedWorkerModelEntry {
  resolved_path: string | null;
  default_model: string | null;
  models: WorkerModelOption[];
  checked_at: string;
  config_fingerprint?: string;
  probe_outcome?: AcpProbeOutcomeKind;
  probe_detail?: string;
  available_modes?: CustomAcpModeOption[];
  default_mode?: string | null;
}

export interface WorkerModelsCacheFile {
  version: 1;
  runtimes: Partial<Record<string, CachedWorkerModelEntry>>;
}

export interface CliModelProbeOutcome {
  default_model: string | null;
  models: WorkerModelOption[];
  available_modes?: RuntimeModeOption[];
  default_mode?: string | null;
}

export interface AcpModelProbeOutcome {
  outcome: AcpProbeOutcomeKind;
  default_model: string | null;
  models: WorkerModelOption[];
  detail?: string;
  available_modes?: CustomAcpModeOption[];
  default_mode?: string | null;
}

export type ExternalCliRuntime = Exclude<WorkerRuntime, 'dsh'>;

export interface WorkerModelProberDeps {
  signal?: AbortSignal;
  probeCli?: (
    runtime: ExternalCliRuntime,
    executable: string,
    env: NodeJS.ProcessEnv,
    timeoutMs: number,
  ) => Promise<CliModelProbeOutcome | null>;
  probeAuth?: (
    runtime: ExternalCliRuntime,
    executable: string,
    env: NodeJS.ProcessEnv,
    timeoutMs: number,
  ) => Promise<CliAuthProbeOutcome>;
  probeCustomAcp?: (
    launch: ResolvedAcpWorkerLaunchConfig,
    executable: string,
    env: NodeJS.ProcessEnv,
    timeoutMs: number,
  ) => Promise<AcpModelProbeOutcome>;
  resolveAcpLaunches?: () => Promise<ResolvedAcpWorkerLaunchConfig[]>;
  timeoutMs?: number;
  authTimeoutMs?: number;
  authCacheTtlMs?: number;
  now?: () => Date;
  onAuthChanged?: () => void;
}

export function workerModelsCachePath(ownerRoot: string): string {
  return join(ownerRoot, 'worker-models-cache.json');
}

/** Guard error thrown when a Vitest run attempts to write worker-models-cache.json into real ~/.nanoassistant. */
export class TestHomeWriteGuardError extends Error {
  constructor(ownerRoot: string) {
    super(
      `Refusing to write worker-models-cache.json into real user home (${ownerRoot}) during Vitest; isolate gateway.environment.NANO_OWNER_CONFIG_ROOT`,
    );
    this.name = 'TestHomeWriteGuardError';
  }
}

/** Refuse writes into the real ~/.nanoassistant directory while running under Vitest. */
export function assertSafeWorkerCacheOwnerRoot(ownerRoot: string): void {
  if (!process.env.VITEST) return;
  const realDefaultRoot = resolve(join(homedir(), '.nanoassistant'));
  if (resolve(ownerRoot) === realDefaultRoot) {
    throw new TestHomeWriteGuardError(ownerRoot);
  }
}

function cleanReasoningEfforts(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const val = typeof item === 'string' ? item.trim() : '';
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out.length > 0 ? out : undefined;
}

function cleanModeOptions(raw: readonly unknown[], secretValues?: readonly string[]): CustomAcpModeOption[] {
  const seen = new Set<string>();
  const out: CustomAcpModeOption[] = [];
  for (const item of raw) {
    if (out.length >= MAX_CUSTOM_ACP_MODES) break;
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawId = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!rawId || rawId.length > 80 || seen.has(rawId)) continue;
    seen.add(rawId);
    const rawName = typeof rec.name === 'string' ? rec.name.replace(/\s+/g, ' ').trim() : '';
    const safeName = rawName && secretValues?.length ? scrubProbeText(rawName, secretValues) : rawName;
    const clippedName = safeName.length > 120 ? `${safeName.slice(0, 119)}…` : safeName;
    const rawDesc = typeof rec.description === 'string' ? rec.description.replace(/\s+/g, ' ').trim() : '';
    const safeDesc = rawDesc && secretValues?.length ? scrubProbeText(rawDesc, secretValues) : rawDesc;
    const clippedDesc = safeDesc.length > MAX_CUSTOM_ACP_MODE_DESCRIPTION_CHARS
      ? `${safeDesc.slice(0, MAX_CUSTOM_ACP_MODE_DESCRIPTION_CHARS - 1)}…`
      : safeDesc;
    const riskTier: RuntimeModeRiskTier =
      rec.risk_tier === 'conservative' || rec.risk_tier === 'balanced' || rec.risk_tier === 'elevated'
        ? rec.risk_tier
        : inferRuntimeModeRiskTier(rawId);
    out.push({
      id: rawId,
      ...(clippedName && clippedName !== rawId ? { name: clippedName } : {}),
      ...(clippedDesc ? { description: clippedDesc } : {}),
      risk_tier: riskTier,
    });
  }
  return out;
}

function cleanModelOptions(raw: readonly WorkerModelOption[]): WorkerModelOption[] {
  const seen = new Set<string>();
  const out: WorkerModelOption[] = [];
  for (const item of raw) {
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName = typeof item.display_name === 'string' && item.display_name.trim() ? item.display_name.trim() : undefined;
    const reasoningEfforts = cleanReasoningEfforts(item.reasoning_efforts);
    const defaultReasoningEffort = typeof item.default_reasoning_effort === 'string' && item.default_reasoning_effort.trim()
      ? item.default_reasoning_effort.trim()
      : undefined;
    out.push({
      id,
      ...(displayName && displayName !== id ? { display_name: displayName } : {}),
      ...(item.is_default ? { is_default: true } : {}),
      ...(reasoningEfforts ? { reasoning_efforts: reasoningEfforts } : {}),
      ...(defaultReasoningEffort ? { default_reasoning_effort: defaultReasoningEffort } : {}),
    });
  }
  return out;
}

const VALID_ACP_PROBE_OUTCOMES = new Set<AcpProbeOutcomeKind>([
  'ready',
  'no_models',
  'not_found',
  'auth_required',
  'handshake_failed',
  'timeout',
]);

/** Read persisted worker model snapshot cache; returns empty structure when missing or corrupt. */
export async function readWorkerModelsCache(ownerRoot: string): Promise<WorkerModelsCacheFile> {
  try {
    const raw = await readFile(workerModelsCachePath(ownerRoot), 'utf8');
    const parsed = JSON.parse(raw) as Partial<WorkerModelsCacheFile>;
    if (parsed && parsed.version === 1 && parsed.runtimes && typeof parsed.runtimes === 'object') {
      const runtimes: WorkerModelsCacheFile['runtimes'] = {};
      for (const [rt, entry] of Object.entries(parsed.runtimes)) {
        if (!((cliWorkerRuntimes as readonly string[]).includes(rt) || isCustomAcpWorkerRuntime(rt))) continue;
        if (!entry || typeof entry !== 'object') continue;
        const models = Array.isArray(entry.models)
          ? cleanModelOptions(entry.models as WorkerModelOption[])
          : [];
        const checkedAt = typeof entry.checked_at === 'string' ? entry.checked_at : new Date(0).toISOString();
        const probeOutcome =
          typeof entry.probe_outcome === 'string' && VALID_ACP_PROBE_OUTCOMES.has(entry.probe_outcome as AcpProbeOutcomeKind)
            ? (entry.probe_outcome as AcpProbeOutcomeKind)
            : undefined;
        const availableModes = Array.isArray(entry.available_modes)
          ? cleanModeOptions(entry.available_modes)
          : undefined;
        const defaultMode =
          typeof entry.default_mode === 'string' && entry.default_mode.trim()
            ? entry.default_mode.trim()
            : entry.default_mode === null
              ? null
              : undefined;
        runtimes[rt] = {
          resolved_path: typeof entry.resolved_path === 'string' ? entry.resolved_path : null,
          default_model: typeof entry.default_model === 'string' && entry.default_model.trim() ? entry.default_model.trim() : null,
          models,
          checked_at: checkedAt,
          ...(typeof entry.config_fingerprint === 'string' && entry.config_fingerprint ? { config_fingerprint: entry.config_fingerprint } : {}),
          ...(probeOutcome ? { probe_outcome: probeOutcome } : {}),
          ...(typeof entry.probe_detail === 'string' && entry.probe_detail.trim() ? { probe_detail: entry.probe_detail.trim() } : {}),
          ...(availableModes && availableModes.length > 0 ? { available_modes: availableModes } : {}),
          ...(defaultMode !== undefined ? { default_mode: defaultMode } : {}),
        };
      }
      return { version: 1, runtimes };
    }
  } catch {
    // Missing or unreadable cache degrades cleanly to unprobed state.
  }
  return { version: 1, runtimes: {} };
}

/** Atomically write the node-owned worker models cache file. */
export async function writeWorkerModelsCache(ownerRoot: string, cache: WorkerModelsCacheFile): Promise<void> {
  assertSafeWorkerCacheOwnerRoot(ownerRoot);
  await atomicPrivate(workerModelsCachePath(ownerRoot), JSON.stringify(cache, null, 2) + '\n');
}

async function stopProbe(proc: ChildProcess): Promise<void> {
  if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) return;
  if (process.platform === 'win32') {
    // The direct child of a batch probe is cmd.exe. Killing it first orphans the CLI.
    try {
      await terminateRuntimeTree(proc.pid);
    } catch (error) {
      if (proc.exitCode === null && proc.signalCode === null) throw error;
    }
    return;
  }
  try {
    proc.kill('SIGTERM');
  } catch {
    // Ignore exit race.
  }
  const force = setTimeout(() => {
    if (proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // Ignore exit race.
      }
    }
  }, 500);
  force.unref();
}

function spawnForProbe(executable: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): ChildProcess {
  signal?.throwIfAborted();
  const proc = spawnWindowsSafe(executable, args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  if (signal) {
    const cancel = () => {
      if (proc.pid && proc.exitCode === null && proc.signalCode === null)
        void terminateRuntimeTree(proc.pid).catch(() => stopProbe(proc)).catch(() => {});
    };
    signal.addEventListener('abort', cancel, {once: true});
    proc.once('close', () => signal.removeEventListener('abort', cancel));
  }
  return proc;
}

function probeJsonRpcCli(
  executable: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  drive: (
    request: (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>,
    notify: (method: string, params?: Record<string, unknown>) => void,
  ) => Promise<CliModelProbeOutcome | null>,
): Promise<CliModelProbeOutcome | null> {
  return new Promise<CliModelProbeOutcome | null>(resolvePromise => {
    let settled = false;
    const finish = (value: CliModelProbeOutcome | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rl?.close();
      resolvePromise(stopProbe(proc).then(() => value, () => null));
    };

    const proc = spawnForProbe(executable, args, cwd, env, signal);
    const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void }>();
    let nextId = 1;

    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref();

    const rl = proc.stdout ? createInterface({ input: proc.stdout, crlfDelay: Infinity }) : undefined;
    rl?.on('line', line => {
      if (!line.trim()) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      const id = typeof msg.id === 'number' ? msg.id : undefined;
      if (id === undefined) return;
      const waiter = pending.get(id);
      if (!waiter) return;
      pending.delete(id);
      if (msg.error && typeof msg.error === 'object') {
        waiter.reject(new Error(String((msg.error as Record<string, unknown>).message ?? 'RPC error')));
      } else {
        waiter.resolve((msg.result && typeof msg.result === 'object' ? msg.result : {}) as Record<string, unknown>);
      }
    });

    const failAll = (reason: string) => {
      for (const waiter of pending.values()) waiter.reject(new Error(reason));
      pending.clear();
      finish(null);
    };

    proc.once('error', err => failAll(err.message));
    proc.once('exit', () => failAll('probe process exited'));

    const request = (method: string, params: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolveReq, rejectReq) => {
        if (!proc.stdin || proc.stdin.destroyed) {
          rejectReq(new Error('stdin closed'));
          return;
        }
        const id = nextId++;
        pending.set(id, { resolve: resolveReq, reject: rejectReq });
        proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    const notify = (method: string, params?: Record<string, unknown>) => {
      if (!proc.stdin || proc.stdin.destroyed) return;
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) + '\n');
    };

    void drive(request, notify).then(
      outcome => finish(outcome),
      () => finish(null),
    );
  });
}

async function probeCodexModels(
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<CliModelProbeOutcome | null> {
  return probeJsonRpcCli(executable, ['app-server', '--listen', 'stdio://'], tmpdir(), env, timeoutMs, signal, async (request, notify) => {
    const initResult = await request('initialize', {
      clientInfo: { name: 'nano-multiagent', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    notify('initialized', {});
    const collected: WorkerModelOption[] = [];
    let defaultModel: string | null = null;
    let cursor: string | undefined;
    // Query user's local Codex effective config (model & model_reasoning_effort) in parallel with model/list.
    // Bounded with a short timeout so older Codex versions or stubs without config/read never stall discovery.
    const configPromise = Promise.race([
      request('config/read', {}).catch(() => null),
      new Promise<null>(resolve => {
        const t = setTimeout(() => resolve(null), 500);
        t.unref();
      }),
    ]);
    for (let page = 0; page < 10; page++) {
      const response = await request('model/list', cursor ? { cursor } : {});
      const items = Array.isArray(response.data)
        ? response.data
        : Array.isArray(response.models)
          ? response.models
          : [];
      for (const raw of items) {
        if (!raw || typeof raw !== 'object') continue;
        const entry = raw as Record<string, unknown>;
        const id = typeof entry.id === 'string'
          ? entry.id.trim()
          : typeof entry.model === 'string'
            ? entry.model.trim()
            : typeof entry.slug === 'string'
              ? entry.slug.trim()
              : '';
        if (!id) continue;
        const displayName = typeof entry.displayName === 'string'
          ? entry.displayName.trim()
          : typeof entry.display_name === 'string'
            ? entry.display_name.trim()
            : typeof entry.name === 'string'
              ? entry.name.trim()
              : undefined;
        const isDefault = Boolean(entry.isDefault ?? entry.is_default);
        if (isDefault && !defaultModel) defaultModel = id;
        const rawEfforts = Array.isArray(entry.supportedReasoningEfforts)
          ? (entry.supportedReasoningEfforts as unknown[]).map(e =>
              typeof e === 'string'
                ? e
                : e && typeof e === 'object' && typeof (e as Record<string, unknown>).reasoningEffort === 'string'
                  ? ((e as Record<string, unknown>).reasoningEffort as string)
                  : '',
            )
          : undefined;
        const reasoningEfforts = cleanReasoningEfforts(rawEfforts);
        const defaultEffort = typeof entry.defaultReasoningEffort === 'string' && entry.defaultReasoningEffort.trim()
          ? entry.defaultReasoningEffort.trim()
          : undefined;
        collected.push({
          id,
          ...(displayName ? { display_name: displayName } : {}),
          ...(isDefault ? { is_default: true } : {}),
          ...(reasoningEfforts ? { reasoning_efforts: reasoningEfforts } : {}),
          ...(defaultEffort ? { default_reasoning_effort: defaultEffort } : {}),
        });
      }
      const nextCursor = typeof response.nextCursor === 'string' && response.nextCursor.trim()
        ? response.nextCursor.trim()
        : undefined;
      if (!nextCursor) break;
      cursor = nextCursor;
    }
    const models = cleanModelOptions(collected);
    if (!models.length) return null;
    const configReply = await configPromise;
    const rawConfig = configReply?.config && typeof configReply.config === 'object'
      ? (configReply.config as Record<string, unknown>)
      : configReply;
    const configuredModel = typeof rawConfig?.model === 'string' && rawConfig.model.trim()
      ? rawConfig.model.trim()
      : null;
    const configuredEffort = typeof rawConfig?.model_reasoning_effort === 'string' && rawConfig.model_reasoning_effort.trim()
      ? rawConfig.model_reasoning_effort.trim()
      : null;
    const resolvedDefaultModel = (configuredModel && models.some(m => m.id === configuredModel) ? configuredModel : null)
      ?? defaultModel
      ?? models[0]!.id;
    const adjustedModels: WorkerModelOption[] = models.map(m => {
      const isDefault = m.id === resolvedDefaultModel;
      const appliesConfigEffort = Boolean(
        configuredEffort && m.reasoning_efforts && m.reasoning_efforts.includes(configuredEffort),
      );
      const next: WorkerModelOption = {
        id: m.id,
        ...(m.display_name ? { display_name: m.display_name } : {}),
        ...(isDefault ? { is_default: true } : {}),
        ...(m.reasoning_efforts ? { reasoning_efforts: m.reasoning_efforts } : {}),
        ...(appliesConfigEffort
          ? { default_reasoning_effort: configuredEffort! }
          : m.default_reasoning_effort
            ? { default_reasoning_effort: m.default_reasoning_effort }
            : {}),
      };
      return next;
    });
    const initCapabilities = (initResult?.capabilities && typeof initResult.capabilities === 'object'
      ? (initResult.capabilities as Record<string, unknown>)
      : undefined);
    const autoReviewExplicitlyUnsupported =
      initCapabilities?.approvalsReviewer === false
      || initCapabilities?.autoReview === false
      || rawConfig?.supports_auto_review === false;
    const codexModes: RuntimeModeOption[] = (autoReviewExplicitlyUnsupported
      ? CODEX_MODE_PRESETS.filter(mode => mode.id !== 'auto-review')
      : CODEX_MODE_PRESETS
    ).map(mode => ({ ...mode }));
    return {
      default_model: resolvedDefaultModel,
      models: adjustedModels,
      available_modes: codexModes,
      default_mode: autoReviewExplicitlyUnsupported ? 'on-request' : 'auto-review',
    };
  });
}

async function probeClaudeSupportedPermissionModes(
  executable: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<Set<string> | null> {
  return new Promise<Set<string> | null>(resolvePromise => {
    let settled = false;
    let output = '';
    const proc = spawnForProbe(executable, ['--help'], tmpdir(), env, signal);
    const finish = (value: Set<string> | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(stopProbe(proc).then(() => value, () => value));
    };
    const timer = setTimeout(() => finish(null), 2_000);
    timer.unref();
    proc.stdout?.on('data', chunk => { output += String(chunk); });
    proc.stderr?.on('data', chunk => { output += String(chunk); });
    proc.once('error', () => finish(null));
    proc.once('exit', () => {
      const match = /--permission-mode\b[^\n]*\(choices:\s*([^)]+)\)/i.exec(output);
      if (!match?.[1]) {
        finish(null);
        return;
      }
      const choices = [...match[1].matchAll(/"([^"]+)"/g)].map(item => item[1]!.trim()).filter(Boolean);
      finish(choices.length > 0 ? new Set(choices) : null);
    });
  });
}

async function probeClaudeModels(
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<CliModelProbeOutcome | null> {
  const [modelsResult, supportedModes] = await Promise.all([
    probeClaudeModelsHandshake(executable, env, timeoutMs, signal),
    probeClaudeSupportedPermissionModes(executable, env, signal).catch(() => null),
  ]);
  if (!modelsResult) return null;
  const availableModes: RuntimeModeOption[] = (supportedModes
    ? CLAUDE_MODE_PRESETS.filter(preset => supportedModes.has(preset.id))
    : CLAUDE_MODE_PRESETS
  ).map(mode => ({ ...mode }));
  const finalModes = availableModes.length > 0 ? availableModes : CLAUDE_MODE_PRESETS.map(mode => ({ ...mode }));
  const defaultMode = finalModes.some(m => m.id === 'auto')
    ? 'auto'
    : finalModes.some(m => m.id === 'acceptEdits')
      ? 'acceptEdits'
      : finalModes[0]!.id;
  return {
    ...modelsResult,
    available_modes: finalModes,
    default_mode: defaultMode,
  };
}

function probeClaudeModelsHandshake(
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<CliModelProbeOutcome | null> {
  return new Promise<CliModelProbeOutcome | null>(resolvePromise => {
    let settled = false;
    const finish = (value: CliModelProbeOutcome | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rl?.close();
      resolvePromise(stopProbe(proc).then(() => value, () => null));
    };

    const args = ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json'];
    const proc = spawnForProbe(executable, args, tmpdir(), env, signal);
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref();

    const extractFromPayload = (payload: Record<string, unknown>): CliModelProbeOutcome | null => {
      const rawModels = Array.isArray(payload.models)
        ? payload.models
        : Array.isArray((payload.response as Record<string, unknown> | undefined)?.models)
          ? ((payload.response as Record<string, unknown>).models as unknown[])
          : null;
      if (!rawModels) return null;
      const collected: WorkerModelOption[] = [];
      let defaultModel: string | null = null;
      for (const item of rawModels) {
        if (typeof item === 'string' && item.trim()) {
          collected.push({ id: item.trim() });
          continue;
        }
        if (!item || typeof item !== 'object') continue;
        const entry = item as Record<string, unknown>;
        const id = typeof entry.value === 'string'
          ? entry.value.trim()
          : typeof entry.id === 'string'
            ? entry.id.trim()
            : typeof entry.model === 'string'
              ? entry.model.trim()
              : '';
        if (!id) continue;
        const displayName = typeof entry.displayName === 'string'
          ? entry.displayName.trim()
          : typeof entry.display_name === 'string'
            ? entry.display_name.trim()
            : typeof entry.name === 'string'
              ? entry.name.trim()
              : undefined;
        const isDefault = Boolean(entry.isDefault ?? entry.is_default);
        if (isDefault && !defaultModel) defaultModel = id;
        const rawEfforts = Array.isArray(entry.supportedEffortLevels)
          ? (entry.supportedEffortLevels as unknown[]).map(e => (typeof e === 'string' ? e : ''))
          : Array.isArray(entry.supportedReasoningEfforts)
            ? (entry.supportedReasoningEfforts as unknown[]).map(e =>
                typeof e === 'string'
                  ? e
                  : e && typeof e === 'object' && typeof (e as Record<string, unknown>).reasoningEffort === 'string'
                    ? ((e as Record<string, unknown>).reasoningEffort as string)
                    : '',
              )
            : undefined;
        const reasoningEfforts = cleanReasoningEfforts(rawEfforts);
        const defaultEffort = typeof entry.defaultEffortLevel === 'string' && entry.defaultEffortLevel.trim()
          ? entry.defaultEffortLevel.trim()
          : typeof entry.defaultReasoningEffort === 'string' && entry.defaultReasoningEffort.trim()
            ? entry.defaultReasoningEffort.trim()
            : undefined;
        collected.push({
          id,
          ...(displayName ? { display_name: displayName } : {}),
          ...(isDefault ? { is_default: true } : {}),
          ...(reasoningEfforts ? { reasoning_efforts: reasoningEfforts } : {}),
          ...(defaultEffort ? { default_reasoning_effort: defaultEffort } : {}),
        });
      }
      const models = cleanModelOptions(collected);
      if (!models.length) return null;
      const explicitDefault = typeof payload.defaultModel === 'string'
        ? payload.defaultModel.trim()
        : typeof payload.model === 'string'
          ? payload.model.trim()
          : null;
      return { default_model: defaultModel ?? explicitDefault ?? models[0]!.id, models };
    };

    const rl = proc.stdout ? createInterface({ input: proc.stdout, crlfDelay: Infinity }) : undefined;
    rl?.on('line', line => {
      if (!line.trim()) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type === 'control_response' && msg.response && typeof msg.response === 'object') {
        const resp = msg.response as Record<string, unknown>;
        const nested = resp.response && typeof resp.response === 'object' ? (resp.response as Record<string, unknown>) : resp;
        const outcome = extractFromPayload(nested);
        finish(outcome);
        return;
      }
      if (msg.type === 'system' && msg.subtype === 'init') {
        const outcome = extractFromPayload(msg);
        if (outcome) finish(outcome);
      }
    });

    proc.once('error', () => finish(null));
    proc.once('exit', () => finish(null));

    // Send a zero-token control initialize handshake without submitting any user prompt.
    if (proc.stdin && !proc.stdin.destroyed) {
      proc.stdin.write(JSON.stringify({
        type: 'control_request',
        request_id: 'probe-init-1',
        request: { subtype: 'initialize' },
      }) + '\n');
    }
  });
}

const AUTH_ERROR_RE =
  /\b(auth(?:entication|orization)?\s*(?:required|failed|expired)|unauthenticated|unauthorized|not\s+logged\s+in|login\s+required|please\s+log\s*in|invalid\s+api\s*key|missing\s+api\s*key|401)\b/i;

// A redacted identifier would point at another model. Reject the whole probe before any write.
function safeAcpSelection(
  result: Pick<AcpModelProbeOutcome, 'models' | 'default_model' | 'available_modes' | 'default_mode'>,
  secrets: string[],
): boolean {
  try {
    rejectSecretEcho([result.models, result.default_model, result.available_modes?.map(mode => mode.id), result.default_mode], secrets);
    return true;
  } catch {
    return false;
  }
}

function safeAcpProbe(result: AcpModelProbeOutcome, secrets: string[]): AcpModelProbeOutcome {
  return safeAcpSelection(result, secrets) ? result : {
    outcome: 'handshake_failed', models: [], default_model: null, detail: 'ACP 返回的模型或模式无效',
  };
}

function scrubProbeText(raw: string, secretValues?: readonly string[]): string {
  // Collapsing whitespace first changes private paths and defeats exact redaction.
  let text = raw;
  if (secretValues && secretValues.length > 0) {
    const registry = new SecretRedactionRegistry();
    registry.registerValues(secretValues);
    text = registry.redactText(text);
  }
  text = text.replace(/\s+/g, ' ').trim()
    .replace(/\b(Bearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi, '$1[REDACTED]')
    .replace(/\b(?:sk-ant-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED]');
  return text.length > 260 ? `${text.slice(0, 259)}…` : text;
}

function extractAcpV1ModelsAndModes(
  setup: Record<string, unknown>,
  secretValues?: readonly string[],
): {
  defaultModel: string | null;
  models: WorkerModelOption[];
  availableModes: CustomAcpModeOption[];
  defaultMode: string | null;
} {
  const configOptions = Array.isArray(setup.configOptions) ? setup.configOptions : [];
  const modelConfig = configOptions.find(item => {
    if (!item || typeof item !== 'object') return false;
    const rec = item as Record<string, unknown>;
    return rec.id === 'model' || rec.category === 'model';
  }) as Record<string, unknown> | undefined;
  const effortConfig = configOptions.find(item => {
    if (!item || typeof item !== 'object') return false;
    const rec = item as Record<string, unknown>;
    return rec.id === 'thought_level' || rec.category === 'thought_level' || rec.id === 'reasoning_effort';
  }) as Record<string, unknown> | undefined;
  const modeConfig = configOptions.find(item => {
    if (!item || typeof item !== 'object') return false;
    const rec = item as Record<string, unknown>;
    return rec.id === 'mode' || rec.category === 'mode';
  }) as Record<string, unknown> | undefined;

  const modeById = new Map<string, { id: string; name?: string; description?: string }>();
  const collectModeOptions = (items: unknown[]) => {
    for (const entry of items) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      if (Array.isArray(rec.options)) {
        collectModeOptions(rec.options);
        continue;
      }
      const value = typeof rec.value === 'string' ? rec.value.trim() : typeof rec.id === 'string' ? rec.id.trim() : '';
      if (!value) continue;
      const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : undefined;
      const description = typeof rec.description === 'string' && rec.description.trim() ? rec.description.trim() : undefined;
      const existing = modeById.get(value);
      if (!existing) {
        modeById.set(value, { id: value, ...(name ? { name } : {}), ...(description ? { description } : {}) });
      } else {
        if (!existing.name && name) existing.name = name;
        if (!existing.description && description) existing.description = description;
      }
    }
  };
  let defaultMode: string | null = null;
  if (setup.modes && typeof setup.modes === 'object') {
    const modesBlock = setup.modes as Record<string, unknown>;
    if (typeof modesBlock.currentModeId === 'string' && modesBlock.currentModeId.trim()) {
      defaultMode = modesBlock.currentModeId.trim();
    }
    if (Array.isArray(modesBlock.availableModes)) collectModeOptions(modesBlock.availableModes);
  }
  if (modeConfig) {
    if (!defaultMode && typeof modeConfig.currentValue === 'string' && modeConfig.currentValue.trim()) {
      defaultMode = modeConfig.currentValue.trim();
    }
    if (Array.isArray(modeConfig.options)) collectModeOptions(modeConfig.options);
  }
  const availableModes = cleanModeOptions([...modeById.values()], secretValues);

  const effortValues: string[] = [];
  if (effortConfig && Array.isArray(effortConfig.options)) {
    const flattenEfforts = (items: unknown[]) => {
      for (const entry of items) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as Record<string, unknown>;
        if (Array.isArray(rec.options)) {
          flattenEfforts(rec.options);
          continue;
        }
        if (typeof rec.value === 'string' && rec.value.trim()) effortValues.push(rec.value.trim());
      }
    };
    flattenEfforts(effortConfig.options);
  }
  const sharedEfforts = cleanReasoningEfforts(effortValues);
  const sharedDefaultEffort = effortConfig && typeof effortConfig.currentValue === 'string' && effortConfig.currentValue.trim()
    ? effortConfig.currentValue.trim()
    : undefined;

  const collected: WorkerModelOption[] = [];
  let defaultModel: string | null = null;
  if (modelConfig && Array.isArray(modelConfig.options)) {
    if (typeof modelConfig.currentValue === 'string' && modelConfig.currentValue.trim()) {
      defaultModel = modelConfig.currentValue.trim();
    }
    const flatten = (items: unknown[]) => {
      for (const entry of items) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as Record<string, unknown>;
        if (Array.isArray(rec.options)) {
          flatten(rec.options);
          continue;
        }
        const id = typeof rec.value === 'string' ? rec.value.trim() : '';
        if (!id) continue;
        const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : undefined;
        collected.push({
          id,
          ...(name ? { display_name: name } : {}),
          ...(id === defaultModel ? { is_default: true } : {}),
          ...(sharedEfforts ? { reasoning_efforts: sharedEfforts } : {}),
          ...(sharedDefaultEffort ? { default_reasoning_effort: sharedDefaultEffort } : {}),
        });
      }
    };
    flatten(modelConfig.options);
  } else if (setup.models && typeof setup.models === 'object') {
    const modelsBlock = setup.models as Record<string, unknown>;
    if (typeof modelsBlock.currentModelId === 'string' && modelsBlock.currentModelId.trim()) {
      defaultModel = modelsBlock.currentModelId.trim();
    }
    const avail = Array.isArray(modelsBlock.availableModels) ? modelsBlock.availableModels : [];
    for (const entry of avail) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const id = typeof rec.modelId === 'string' ? rec.modelId.trim() : typeof rec.id === 'string' ? rec.id.trim() : '';
      if (!id) continue;
      const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : undefined;
      collected.push({
        id,
        ...(name ? { display_name: name } : {}),
        ...(id === defaultModel ? { is_default: true } : {}),
        ...(sharedEfforts ? { reasoning_efforts: sharedEfforts } : {}),
        ...(sharedDefaultEffort ? { default_reasoning_effort: sharedDefaultEffort } : {}),
      });
    }
  }
  const models = cleanModelOptions(collected);
  return {
    defaultModel: defaultModel ?? models[0]?.id ?? null,
    models,
    availableModes,
    defaultMode,
  };
}

/** Zero-token ACP v1 handshake and model probe shared by Antigravity and custom ACP workers. */
export async function probeAcpV1Models(
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = DEFAULT_ACP_MODEL_PROBE_TIMEOUT_MS,
  options?: {
    signal?: AbortSignal;
    secretValues?: readonly string[];
    mode?: string;
  },
): Promise<AcpModelProbeOutcome> {
  const probeDir = await mkdtemp(join(tmpdir(), 'nano-acp-probe-'));
  try {
    return await new Promise<AcpModelProbeOutcome>(resolvePromise => {
      let settled = false;
      let timedOut = false;
      let stderrText = '';
      let spawnErrCode: string | undefined;
      let initAuthMethodsCount = 0;
      let phase = 'initialize';

      const finish = (value: AcpModelProbeOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        rl?.close();
        resolvePromise(stopProbe(proc).then(() => value, (): AcpModelProbeOutcome => ({
          outcome: 'handshake_failed', default_model: null, models: [], detail: '无法结束引擎探测进程',
        })));
      };

      let proc: ChildProcess;
      try {
        proc = spawnForProbe(executable, args, probeDir, env, options?.signal);
      } catch (error) {
        settled = true;
        resolvePromise({
          outcome: 'handshake_failed',
          default_model: null,
          models: [],
          detail: scrubProbeText(error instanceof Error ? error.message : String(error), options?.secretValues ?? []),
        });
        return;
      }
      const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (err: Error & { code?: number }) => void }>();
      let nextId = 1;

      proc.stderr?.on('data', chunk => {
        if (stderrText.length < 4_096) {
          stderrText += chunk.toString('utf8').slice(0, 4_096 - stderrText.length);
        }
      });

      const timer = setTimeout(() => {
        timedOut = true;
        finish({
          outcome: 'timeout',
          default_model: null,
          models: [],
          detail: `引擎检测超时（>${Math.round(timeoutMs / 1000)}s，等待 ${phase}），可重新检测；若持续超时，请检查引擎启动或登录状态。`,
        });
      }, timeoutMs);
      timer.unref();

      const rl = proc.stdout ? createInterface({ input: proc.stdout, crlfDelay: Infinity }) : undefined;
      rl?.on('line', line => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          // Tolerate non-JSON startup banners on stdout from third-party ACP v1 wrappers.
          return;
        }
        const id = typeof msg.id === 'number' ? msg.id : undefined;
        if (id === undefined) return;
        const waiter = pending.get(id);
        if (!waiter) return;
        pending.delete(id);
        if (msg.error && typeof msg.error === 'object') {
          const errObj = msg.error as Record<string, unknown>;
          const err = Object.assign(
            new Error(String(errObj.message ?? 'RPC error')),
            typeof errObj.code === 'number' ? { code: errObj.code } : {},
          );
          waiter.reject(err);
        } else {
          waiter.resolve((msg.result && typeof msg.result === 'object' ? msg.result : {}) as Record<string, unknown>);
        }
      });

      const failAll = (reason: string, code?: string) => {
        if (code) spawnErrCode = code;
        for (const waiter of pending.values()) waiter.reject(new Error(reason));
        pending.clear();
      };

      proc.once('error', (err: NodeJS.ErrnoException) => failAll(err.message, err.code));
      proc.once('exit', (code, signal) => {
        const detail = code !== null ? `exit code ${code}` : signal ? `signal ${signal}` : 'process exited';
        failAll(`probe process exited (${detail})`);
      });

      const request = (method: string, params: Record<string, unknown>) =>
        new Promise<Record<string, unknown>>((resolveReq, rejectReq) => {
          if (!proc.stdin || proc.stdin.destroyed) {
            rejectReq(new Error('stdin closed'));
            return;
          }
          const id = nextId++;
          pending.set(id, { resolve: resolveReq, reject: rejectReq });
          proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        });

      void (async () => {
        try {
          const initResult = await request('initialize', {
            protocolVersion: 1,
            clientCapabilities: {},
            clientInfo: { name: 'nano-multiagent', version: '0.1.0' },
          });
          if (Array.isArray(initResult.authMethods)) {
            initAuthMethodsCount = initResult.authMethods.length;
          }
          phase = 'session/new';
          const setup = await request('session/new', { cwd: probeDir, mcpServers: [] });
          const extracted = extractAcpV1ModelsAndModes(setup, options?.secretValues);
          const modeIds = extracted.availableModes.map(mode => mode.id);
          if (
            options?.mode &&
            modeIds.length > 0 &&
            !modeIds.includes(options.mode)
          ) {
            finish({
              outcome: 'handshake_failed',
              default_model: null,
              models: [],
              detail: `配置的模式 "${options.mode}" 不受支持（可选：${modeIds.join(', ')}）`,
              available_modes: extracted.availableModes,
              default_mode: extracted.defaultMode,
            });
            return;
          }
          if (extracted.models.length > 0) {
            finish({
              outcome: 'ready',
              default_model: extracted.defaultModel,
              models: extracted.models,
              available_modes: extracted.availableModes,
              default_mode: extracted.defaultMode,
            });
            return;
          }
          finish({
            outcome: 'no_models',
            default_model: null,
            models: [],
            detail: 'ACP v1 握手成功；未上报可选模型列表，派工时将使用引擎默认模型',
            available_modes: extracted.availableModes,
            default_mode: extracted.defaultMode,
          });
        } catch (error) {
          if (timedOut) return;
          const rawMessage = error instanceof Error ? error.message : String(error);
          const combined = `${rawMessage}\n${stderrText}`;
          const scrubbed = scrubProbeText(rawMessage || stderrText, options?.secretValues);
          const scrubbedStderr = scrubProbeText(stderrText, options?.secretValues);
          if (spawnErrCode === 'ENOENT' || spawnErrCode === 'EACCES') {
            finish({
              outcome: 'not_found',
              default_model: null,
              models: [],
              detail: `无法启动引擎（${spawnErrCode}）`,
            });
            return;
          }
          const rpcCode = error && typeof error === 'object' && 'code' in error ? (error as { code?: number }).code : undefined;
          if (rpcCode === -32000 || AUTH_ERROR_RE.test(combined) || (initAuthMethodsCount > 0 && /auth|login|credential/i.test(combined))) {
            finish({
              outcome: 'auth_required',
              default_model: null,
              models: [],
              detail: `引擎尚未完成登录认证，请先在节点终端完成登录后再刷新（${scrubbed || 'auth required'}）`,
            });
            return;
          }
          const detailBody = scrubbedStderr && !scrubbed.includes(scrubbedStderr)
            ? `${scrubbed} (${scrubbedStderr})`
            : scrubbed || scrubbedStderr || 'ACP v1 握手失败';
          finish({
            outcome: 'handshake_failed',
            default_model: null,
            models: [],
            detail: `ACP v1 握手失败：${scrubProbeText(detailBody, options?.secretValues)}`,
          });
        }
      })();
    });
  } finally {
    await rm(probeDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function probeAntigravityModels(
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<CliModelProbeOutcome | null> {
  const res = await probeAcpV1Models(executable, ['acp', '--process-per-session'], env, timeoutMs, {signal});
  if (res.outcome !== 'ready' || res.models.length === 0) return null;
  const cleanedModes = res.available_modes ? cleanModeOptions(res.available_modes) : [];
  return {
    default_model: res.default_model,
    models: res.models,
    ...(cleanedModes.length > 0 ? { available_modes: cleanedModes } : {}),
    ...(res.default_mode !== undefined ? { default_mode: res.default_mode } : {}),
  };
}

/** Default zero-token CLI model prober dispatching to each runtime's native protocol. */
export async function probeExternalCliModels(
  runtime: ExternalCliRuntime,
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = DEFAULT_CLI_MODEL_PROBE_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<CliModelProbeOutcome | null> {
  if (runtime === 'codex') return probeCodexModels(executable, env, timeoutMs, signal);
  if (runtime === 'claude') return probeClaudeModels(executable, env, timeoutMs, signal);
  return probeAntigravityModels(executable, env, timeoutMs, signal);
}

/** Project node-registered DSH models for runtime validation and catalog display. */
export function registeredDshModelDescriptors(node: NodeConfigurationFile): RegisteredDshModelDescriptor[] {
  return node.llm.providers.flatMap(provider =>
    provider.models.map(model => {
      const reasoning = resolveModelReasoning(model, provider);
      const effort = reasoning?.kind === 'selectable' ? reasoning.default : undefined;
      return {
        name: model.name,
        provider: effectiveDshProvider(provider),
        model: model.id ?? model.name,
        display_name: model.display_name ?? model.id ?? model.name,
        ...(effort ? { reasoningEffort: effort === 'none' ? 'off' : effort } : {}),
        ...(reasoning?.kind === 'selectable' ? { reasoningEfforts: reasoning.levels } : {}),
      };
    }),
  );
}

const FAILED_ACP_PROBE_OUTCOMES = new Set<AcpProbeOutcomeKind>([
  'not_found',
  'auth_required',
  'handshake_failed',
  'timeout',
]);

/** Merge node configuration, local executable probes, and cached CLI models into a unified catalog. */
export function buildWorkerRuntimeCatalog(
  node: NodeConfigurationFile,
  probes: readonly DesktopWorkerProbeItem[],
  cache: WorkerModelsCacheFile,
  freshRuntimes: ReadonlySet<ExternalCliRuntime> = new Set(),
  failedRuntimes: ReadonlySet<ExternalCliRuntime> = new Set(),
  acpLaunchConfigs?: readonly ResolvedAcpWorkerLaunchConfig[],
  authStates: ReadonlyMap<ExternalCliRuntime, CliAuthProbeOutcome> = new Map(),
): WorkerRuntimeCatalogItem[] {
  const storedAcpWorkers: StoredAcpWorkerConfig[] = [...(node.gateway?.acp_workers ?? [])]
    .filter(item => item && isCustomAcpWorkerRuntime(item.id))
    .sort((left, right) => compareWorkerRuntimes(left.id, right.id));
  const allowedCustomIds = new Set<CustomAcpWorkerRuntime>(storedAcpWorkers.map(item => item.id));
  const enabledSet = new Set<WorkerRuntime>(
    normalizeNodeWorkerRuntimes(node.gateway?.worker_runtimes, node.gateway?.worker_runtime, allowedCustomIds),
  );
  const probeByRuntime = new Map<WorkerRuntime, DesktopWorkerProbeItem>(probes.map(item => [item.runtime, item]));
  const launchByRuntime = new Map<CustomAcpWorkerRuntime, ResolvedAcpWorkerLaunchConfig>(
    (acpLaunchConfigs ?? []).map(item => [item.id, item]),
  );
  const dshModels: WorkerModelOption[] = node.llm.providers.flatMap(provider =>
    provider.models.map(model => {
      const reasoning = resolveModelReasoning(model, provider);
      return {
        id: model.name,
        display_name: model.display_name ?? model.id ?? model.name,
        ...(model.name === node.llm.default_model ? { is_default: true } : {}),
        ...(reasoning?.kind === 'selectable' ? {
          reasoning_efforts: reasoning.levels,
          default_reasoning_effort: reasoning.default,
        } : {}),
      };
    }),
  );

  const nodeDefaultModes = node.gateway?.runtime_default_modes ?? {};
  const items: WorkerRuntimeCatalogItem[] = [];
  for (const runtime of ['dsh', ...cliWorkerRuntimes] as const) {
    const probe = probeByRuntime.get(runtime);
    const enabled = enabledSet.has(runtime);
    if (runtime === 'dsh') {
      const hasApi = dshModels.length > 0;
      const dshModes = DSH_MODE_PRESETS.map(mode => ({ ...mode }));
      const rawNodeDefault = nodeDefaultModes.dsh;
      const dshDefaultMode = rawNodeDefault && dshModes.some(m => m.id === rawNodeDefault) ? rawNodeDefault : 'smart';
      items.push({
        runtime: 'dsh',
        source: 'builtin',
        enabled,
        available: true,
        resolved_path: probe?.resolved_path ?? process.execPath,
        detail: probe?.detail ?? '内置受管 DSH 运行时已就绪',
        model_probe_status: 'ready',
        default_model: node.llm.default_model || dshModels[0]?.id || null,
        models: dshModels,
        available_modes: dshModes,
        default_mode: dshDefaultMode,
        checked_at: null,
        auth_status: hasApi ? 'authenticated' : 'unauthenticated',
        ready_for_main: hasApi,
        unready_reason: hasApi ? null : 'no_llm_api',
        auth_checked_at: null,
      });
      continue;
    }

    const available = Boolean(probe?.available && probe.resolved_path);
    const authOutcome = authStates.get(runtime);
    const authStatus: CliAuthStatus = !available ? 'unknown' : (authOutcome?.auth_status ?? 'unknown');
    const authCheckedAt: string | null = !available ? null : (authOutcome?.checked_at ?? null);
    const cached = cache.runtimes[runtime];
    let modelProbeStatus: WorkerModelProbeStatus;
    let defaultModel: string | null = null;
    let models: WorkerModelOption[] = [];
    let checkedAt: string | null = null;

    if (!available || authStatus === 'unauthenticated') {
      modelProbeStatus = 'unavailable';
    } else if (cached && cached.models.length > 0) {
      const samePath = !cached.resolved_path || cached.resolved_path === probe!.resolved_path;
      if (samePath) {
        modelProbeStatus = freshRuntimes.has(runtime) ? 'ready' : 'cached';
        defaultModel = cached.default_model;
        models = cached.models;
        checkedAt = cached.checked_at;
      } else {
        modelProbeStatus = failedRuntimes.has(runtime) ? 'unavailable' : 'unprobed';
      }
    } else {
      modelProbeStatus = failedRuntimes.has(runtime) ? 'unavailable' : 'unprobed';
    }

    let readyForMain = false;
    let unreadyReason: CliUnreadyReason | null = null;
    if (!available) {
      readyForMain = false;
      unreadyReason = 'not_installed';
    } else if (authStatus === 'authenticated') {
      readyForMain = true;
      unreadyReason = null;
    } else if (authStatus === 'unauthenticated') {
      readyForMain = false;
      unreadyReason = 'not_logged_in';
    } else if (modelProbeStatus === 'ready') {
      // Older CLI build where auth status subcommand returned unknown, but live model probe succeeded.
      readyForMain = true;
      unreadyReason = null;
    } else {
      readyForMain = false;
      unreadyReason = 'auth_probe_failed';
    }

    const samePath = Boolean(cached && (!cached.resolved_path || cached.resolved_path === probe?.resolved_path));
    const cachedBuiltinModes = samePath && cached?.available_modes?.length
      ? cleanModeOptions(cached.available_modes)
      : undefined;
    const builtinAvailableModes: RuntimeModeOption[] = cachedBuiltinModes
      ?? (runtime === 'claude'
        ? CLAUDE_MODE_PRESETS.map(mode => ({ ...mode }))
        : runtime === 'codex'
          ? CODEX_MODE_PRESETS.map(mode => ({ ...mode }))
          : []);
    const nodeOverrideMode = nodeDefaultModes[runtime];
    const validOverrideMode = nodeOverrideMode
      && (builtinAvailableModes.length === 0 || builtinAvailableModes.some(m => m.id === nodeOverrideMode))
      ? nodeOverrideMode
      : null;
    const cachedDefaultBuiltin = samePath && cached?.default_mode
      ? cached.default_mode
      : null;
    let resolvedBuiltinDefault: string | null = validOverrideMode;
    if (!resolvedBuiltinDefault) {
      if (runtime === 'antigravity') {
        resolvedBuiltinDefault = builtinAvailableModes.some(m => m.id === 'auto')
          ? 'auto'
          : (cachedDefaultBuiltin ?? builtinAvailableModes[0]?.id ?? defaultModeForBuiltinRuntime(runtime));
      } else {
        const preferred = cachedDefaultBuiltin ?? defaultModeForBuiltinRuntime(runtime);
        resolvedBuiltinDefault = preferred && (builtinAvailableModes.length === 0 || builtinAvailableModes.some(m => m.id === preferred))
          ? preferred
          : (builtinAvailableModes[0]?.id ?? null);
      }
    }

    items.push({
      runtime,
      source: 'builtin',
      enabled,
      available,
      resolved_path: probe?.resolved_path ?? null,
      detail: probe?.detail ?? `未在当前 PATH 中找到 ${runtime === 'antigravity' ? 'agy' : runtime}`,
      model_probe_status: modelProbeStatus,
      default_model: defaultModel,
      models,
      available_modes: builtinAvailableModes,
      default_mode: resolvedBuiltinDefault,
      checked_at: checkedAt,
      auth_status: authStatus,
      ready_for_main: readyForMain,
      unready_reason: unreadyReason,
      auth_checked_at: authCheckedAt,
    });
  }

  for (const stored of storedAcpWorkers) {
    const runtime = stored.id;
    const probe = probeByRuntime.get(runtime);
    const enabled = enabledSet.has(runtime);
    const launch = launchByRuntime.get(runtime);
    const fingerprint = launch ? acpWorkerConfigFingerprint(launch) : undefined;
    const envKeys = launch
      ? [...new Set([...(stored.env_keys ?? []), ...Object.keys(launch.env)])].sort()
      : [...new Set([...(stored.env_keys ?? []), ...Object.keys(stored.env ?? {})])].sort();
    const executableFound = Boolean(probe?.available && probe.resolved_path);
    const cached = cache.runtimes[runtime];
    const cacheValid = Boolean(
      cached &&
      safeAcpSelection(cached, Object.values(launch?.env ?? stored.env ?? {})) &&
      (!fingerprint || !cached.config_fingerprint || cached.config_fingerprint === fingerprint) &&
      (!probe?.resolved_path || !cached.resolved_path || cached.resolved_path === probe.resolved_path),
    );

    let available = executableFound;
    let modelProbeStatus: WorkerModelProbeStatus = 'unprobed';
    let defaultModel: string | null = null;
    let models: WorkerModelOption[] = [];
    let checkedAt: string | null = null;
    let detail = probe?.detail ?? `未找到命令 ${stored.command}`;
    let authStatus: CliAuthStatus = 'unknown';
    let readyForMain = false;
    let unreadyReason: CliUnreadyReason | null = null;
    let authCheckedAt: string | null = null;
    const cachedAvailableModes =
      cacheValid && cached?.available_modes && cached.available_modes.length > 0
        ? cached.available_modes
        : undefined;
    const cachedDefaultMode =
      cacheValid && cached && (cachedAvailableModes || cached.default_mode)
        ? (cached.default_mode ?? null)
        : undefined;

    if (!executableFound) {
      available = false;
      modelProbeStatus = 'unavailable';
      authStatus = 'unknown';
      readyForMain = false;
      unreadyReason = 'not_installed';
    } else if (cacheValid && cached) {
      checkedAt = cached.checked_at;
      authCheckedAt = cached.checked_at;
      if (cached.probe_outcome && FAILED_ACP_PROBE_OUTCOMES.has(cached.probe_outcome)) {
        available = false;
        modelProbeStatus = 'unavailable';
        detail = cached.probe_detail ?? 'ACP v1 探测失败';
        readyForMain = false;
        if (cached.probe_outcome === 'not_found') {
          authStatus = 'unknown';
          unreadyReason = 'not_installed';
        } else if (cached.probe_outcome === 'auth_required') {
          authStatus = 'unauthenticated';
          unreadyReason = 'not_logged_in';
        } else {
          authStatus = 'unknown';
          unreadyReason = 'acp_handshake_failed';
        }
      } else if (cached.probe_outcome === 'no_models') {
        available = true;
        modelProbeStatus = 'unavailable';
        detail = cached.probe_detail ?? 'ACP v1 握手成功；未上报可选模型列表，派工时将使用引擎默认模型';
        authStatus = 'authenticated';
        readyForMain = true;
        unreadyReason = null;
      } else if (cached.models.length > 0) {
        available = true;
        modelProbeStatus = freshRuntimes.has(runtime) ? 'ready' : 'cached';
        defaultModel = cached.default_model;
        models = cached.models;
        detail = probe?.detail ?? `已检测到 · ${probe?.resolved_path ?? stored.command}`;
        authStatus = 'authenticated';
        readyForMain = true;
        unreadyReason = null;
      } else {
        available = true;
        modelProbeStatus = failedRuntimes.has(runtime) ? 'unavailable' : 'unprobed';
        authStatus = 'unknown';
        readyForMain = !failedRuntimes.has(runtime);
        unreadyReason = failedRuntimes.has(runtime) ? 'acp_handshake_failed' : null;
      }
    } else {
      // Stale cache (config_fingerprint or resolved_path changed) invalidates prior failure state.
      available = true;
      modelProbeStatus = !cached && failedRuntimes.has(runtime) ? 'unavailable' : 'unprobed';
      authStatus = 'unknown';
      readyForMain = !( !cached && failedRuntimes.has(runtime) );
      unreadyReason = readyForMain ? null : 'acp_handshake_failed';
    }

    const effectiveCustomDefaultMode =
      nodeDefaultModes[runtime] ?? stored.mode ?? cachedDefaultMode ?? null;
    items.push({
      runtime,
      display_name: stored.display_name,
      source: 'custom_acp',
      enabled,
      available,
      resolved_path: probe?.resolved_path ?? null,
      detail,
      model_probe_status: modelProbeStatus,
      default_model: defaultModel,
      models,
      available_modes: cachedAvailableModes ? cleanModeOptions(cachedAvailableModes) : [],
      default_mode: effectiveCustomDefaultMode,
      checked_at: checkedAt,
      auth_status: authStatus,
      ready_for_main: readyForMain,
      unready_reason: unreadyReason,
      auth_checked_at: authCheckedAt,
      acp: {
        command: stored.command,
        args: [...stored.args],
        ...(stored.mode ? { mode: stored.mode } : {}),
        env_keys: envKeys,
        ...(cachedAvailableModes ? { available_modes: cachedAvailableModes } : {}),
        ...(cachedDefaultMode !== undefined ? { default_mode: cachedDefaultMode } : {}),
      },
    });
  }
  return items;
}

/** Node-owned single-writer manager for worker model probing, zero-token auth readiness, and cache persistence. */
export class WorkerModelCatalogManager {
  private cache: WorkerModelsCacheFile = { version: 1, runtimes: {} };
  private loaded = false;
  private readonly fresh = new Set<ExternalCliRuntime>();
  private readonly failed = new Set<ExternalCliRuntime>();
  private readonly authCache = new Map<ExternalCliRuntime, { outcome: CliAuthProbeOutcome; checkedAtMs: number; resolvedPath: string }>();
  private readonly authGeneration = new Map<ExternalCliRuntime, number>();
  private readonly authInFlight = new Map<ExternalCliRuntime, Promise<void>>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly customGeneration = new Map<ExternalCliRuntime, number>();
  private writeChain: Promise<void> = Promise.resolve();
  private lastProbes: DesktopWorkerProbeItem[] = [];
  private probesInFlight?: Promise<DesktopWorkerProbeItem[]>;
  private coldWarmInFlight?: Promise<void>;
  private onAuthChangedCallback?: () => void;

  constructor(
    private readonly ownerRoot: () => string,
    private readonly nodeConfig: () => NodeConfigurationFile,
    private readonly probeExecutables: () => Promise<DesktopWorkerProbeItem[]>,
    private readonly probeEnv: () => NodeJS.ProcessEnv,
    private readonly deps: WorkerModelProberDeps = {},
  ) {
    this.onAuthChangedCallback = deps.onAuthChanged;
  }

  /** Register or replace the callback invoked when a background SWR auth probe observes a status change. */
  setOnAuthChanged(callback: (() => void) | undefined): void {
    this.onAuthChangedCallback = callback;
  }

  private bumpAuthGeneration(runtime: ExternalCliRuntime): number {
    const next = (this.authGeneration.get(runtime) ?? 0) + 1;
    this.authGeneration.set(runtime, next);
    return next;
  }

  private bumpCustomGeneration(runtime: ExternalCliRuntime): number {
    const next = (this.customGeneration.get(runtime) ?? 0) + 1;
    this.customGeneration.set(runtime, next);
    return next;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.cache = await readWorkerModelsCache(this.ownerRoot());
    this.loaded = true;
  }

  private async loadAcpLaunches(): Promise<ResolvedAcpWorkerLaunchConfig[]> {
    if (!this.deps.resolveAcpLaunches) return [];
    const result = await Promise.resolve(this.deps.resolveAcpLaunches()).catch(() => []);
    return Array.isArray(result) ? result : [];
  }

  private persist(): Promise<void> {
    const ownerRoot = this.ownerRoot();
    // Enforce test isolation before attaching the non-fatal I/O catch so unisolated tests fail loudly.
    assertSafeWorkerCacheOwnerRoot(ownerRoot);
    const snapshot: WorkerModelsCacheFile = {
      version: 1,
      runtimes: { ...this.cache.runtimes },
    };
    this.writeChain = this.writeChain
      .then(() => writeWorkerModelsCache(ownerRoot, snapshot))
      .catch(error => {
        if (error instanceof TestHomeWriteGuardError) throw error;
      });
    return this.writeChain;
  }

  private async ensureAuthProbed(
    probes: readonly DesktopWorkerProbeItem[],
    force: boolean,
    options?: { allowStaleWhileRevalidate?: boolean },
  ): Promise<Map<ExternalCliRuntime, CliAuthProbeOutcome>> {
    const now = this.deps.now ?? (() => new Date());
    const nowMs = now().getTime();
    const ttlMs = this.deps.authCacheTtlMs ?? 60_000;
    const authTimeoutMs = this.deps.authTimeoutMs ?? DEFAULT_CLI_AUTH_PROBE_TIMEOUT_MS;
    const probeAuthFn = this.deps.probeAuth ?? ((rt, exe, e, t) => probeCliAuthStatus(rt, exe, e, t, now, this.deps.signal));
    const env = this.probeEnv();
    const allowSwr = !force && options?.allowStaleWhileRevalidate === true;

    await Promise.all(
      cliWorkerRuntimes.map(async runtime => {
        const probe = probes.find(item => item.runtime === runtime);
        if (!probe?.available || !probe.resolved_path) {
          this.bumpAuthGeneration(runtime);
          this.authCache.delete(runtime);
          return;
        }
        const targetPath = probe.resolved_path;
        const existing = this.authCache.get(runtime);
        if (!force && existing && existing.resolvedPath === targetPath && nowMs - existing.checkedAtMs < ttlMs) {
          return;
        }
        if (allowSwr && existing && existing.resolvedPath === targetPath) {
          if (!this.authInFlight.has(runtime)) {
            const generation = this.authGeneration.get(runtime) ?? 0;
            const previousStatus = existing.outcome.auth_status;
            const bgRun = (async () => {
              const checkedAtMs = now().getTime();
              const outcome = await probeAuthFn(runtime, targetPath, env, authTimeoutMs).catch(
                (): CliAuthProbeOutcome => ({
                  auth_status: 'unknown',
                  detail: `${runtime} auth probe failed`,
                  checked_at: new Date(checkedAtMs).toISOString(),
                }),
              );
              if (this.deps.signal?.aborted) return;
              if ((this.authGeneration.get(runtime) ?? 0) !== generation) return;
              const currentProbe = this.lastProbes.find(item => item.runtime === runtime);
              if (currentProbe && (!currentProbe.available || currentProbe.resolved_path !== targetPath)) return;
              this.authCache.set(runtime, { outcome, checkedAtMs, resolvedPath: targetPath });
              let cacheEvicted = false;
              if (outcome.auth_status === 'unauthenticated') {
                this.fresh.delete(runtime);
                this.failed.add(runtime);
                if (this.cache.runtimes[runtime]) {
                  delete this.cache.runtimes[runtime];
                  cacheEvicted = true;
                }
              }
              if (cacheEvicted) {
                await this.persist();
              }
              if (outcome.auth_status !== previousStatus) {
                this.onAuthChangedCallback?.();
              }
            })().finally(() => {
              if (this.authInFlight.get(runtime) === bgRun) this.authInFlight.delete(runtime);
            });
            this.authInFlight.set(runtime, bgRun);
          }
          return;
        }
        const pendingAuth = this.authInFlight.get(runtime);
        if (!force && pendingAuth) {
          await pendingAuth;
          return;
        }
        const generation = force ? this.bumpAuthGeneration(runtime) : (this.authGeneration.get(runtime) ?? 0);
        const run = (async () => {
          const outcome = await probeAuthFn(runtime, targetPath, env, authTimeoutMs).catch(
            (): CliAuthProbeOutcome => ({
              auth_status: 'unknown',
              detail: `${runtime} auth probe failed`,
              checked_at: new Date(nowMs).toISOString(),
            }),
          );
          if ((this.authGeneration.get(runtime) ?? 0) !== generation) return;
          this.authCache.set(runtime, { outcome, checkedAtMs: now().getTime(), resolvedPath: targetPath });
          let cacheEvicted = false;
          if (outcome.auth_status === 'unauthenticated') {
            this.fresh.delete(runtime);
            this.failed.add(runtime);
            if (this.cache.runtimes[runtime]) {
              delete this.cache.runtimes[runtime];
              cacheEvicted = true;
            }
          }
          if (cacheEvicted) {
            await this.persist();
          }
        })().finally(() => {
          if (this.authInFlight.get(runtime) === run) this.authInFlight.delete(runtime);
        });
        this.authInFlight.set(runtime, run);
        await run;
      }),
    );

    return new Map([...this.authCache.entries()].map(([rt, entry]) => [rt, entry.outcome]));
  }

  /** Probe zero-token auth readiness for one runtime directly (used by CliMainRuntime failure confirmation). */
  async probeRuntimeAuth(runtime: ExternalCliRuntime): Promise<CliAuthStatus> {
    const probes = this.lastProbes.length ? this.lastProbes : await this.probeExecutables();
    this.lastProbes = probes;
    const map = await this.ensureAuthProbed(probes, true);
    return map.get(runtime)?.auth_status ?? 'unknown';
  }

  private resolveInitialProbes(): Promise<DesktopWorkerProbeItem[]> {
    if (this.lastProbes.length > 0) return Promise.resolve(this.lastProbes);
    if (!this.probesInFlight) {
      const run = this.probeExecutables()
        .then(result => {
          if (this.lastProbes.length === 0) this.lastProbes = result;
          return this.lastProbes;
        })
        .finally(() => {
          if (this.probesInFlight === run) this.probesInFlight = undefined;
        });
      this.probesInFlight = run;
    }
    return this.probesInFlight;
  }

  private hasWarmAuthCache(probes: readonly DesktopWorkerProbeItem[]): boolean {
    for (const runtime of cliWorkerRuntimes) {
      const probe = probes.find(item => item.runtime === runtime);
      if (!probe?.available || !probe.resolved_path) continue;
      const existing = this.authCache.get(runtime);
      if (!existing || existing.resolvedPath !== probe.resolved_path) return false;
    }
    return true;
  }

  /** Return whether initial executable discovery has populated at least one probe snapshot. */
  hasCachedProbes(): boolean {
    return this.lastProbes.length > 0;
  }

  private startColdWarmup(): void {
    if (this.coldWarmInFlight || this.deps.signal?.aborted) return;
    const wasColdProbes = this.lastProbes.length === 0;
    const warm = this.snapshot()
      .then(items => {
        if (this.deps.signal?.aborted) return;
        if (
          items.some(
            item => item.runtime !== 'dsh' && (item.auth_status !== 'unknown' || (wasColdProbes && item.available)),
          )
        ) {
          this.onAuthChangedCallback?.();
        }
      })
      .catch(() => {})
      .finally(() => {
        if (this.coldWarmInFlight === warm) this.coldWarmInFlight = undefined;
      });
    this.coldWarmInFlight = warm;
  }

  /** Return cached worker runtimes without blocking on cold executable or auth probes.
   *
   * Triggers a single-flight background warmup when executable probes or initial
   * auth checks have not completed yet, and returns `undefined` so callers avoid
   * presenting synthetic `auth_probe_failed` states during cold boot.
   */
  async cachedSnapshot(): Promise<WorkerRuntimeCatalogItem[] | undefined> {
    if (this.lastProbes.length === 0 || !this.hasWarmAuthCache(this.lastProbes)) {
      this.startColdWarmup();
      return undefined;
    }
    await this.ensureLoaded();
    const acpLaunches = await this.loadAcpLaunches();
    // Re-check after awaiting I/O so concurrent refresh/removeRuntime cannot push us onto a blocking probe.
    const probes = this.lastProbes;
    if (probes.length === 0 || !this.hasWarmAuthCache(probes)) {
      this.startColdWarmup();
      return undefined;
    }
    const authStates = await this.ensureAuthProbed(probes, false, { allowStaleWhileRevalidate: true });
    return buildWorkerRuntimeCatalog(this.nodeConfig(), probes, this.cache, this.fresh, this.failed, acpLaunches, authStates);
  }

  /** Return a non-blocking catalog snapshot from in-memory and disk cache, triggering background warmup if cold. */
  async immediateSnapshot(): Promise<WorkerRuntimeCatalogItem[]> {
    await this.ensureLoaded();
    const acpLaunches = await this.loadAcpLaunches();
    const probes = this.lastProbes;
    if (probes.length > 0 && this.hasWarmAuthCache(probes)) {
      const authStates = await this.ensureAuthProbed(probes, false, { allowStaleWhileRevalidate: true });
      return buildWorkerRuntimeCatalog(this.nodeConfig(), probes, this.cache, this.fresh, this.failed, acpLaunches, authStates);
    }
    this.startColdWarmup();
    const probeByRuntime = new Map<WorkerRuntime, DesktopWorkerProbeItem>(probes.map(item => [item.runtime, item]));
    const authStates = new Map<ExternalCliRuntime, CliAuthProbeOutcome>();
    for (const [rt, entry] of this.authCache.entries()) {
      const probe = probeByRuntime.get(rt);
      if (probe?.available && probe.resolved_path === entry.resolvedPath) {
        authStates.set(rt, entry.outcome);
      }
    }
    return buildWorkerRuntimeCatalog(this.nodeConfig(), probes, this.cache, this.fresh, this.failed, acpLaunches, authStates);
  }

  /** Fast catalog snapshot using SWR (<=60s) zero-token auth check + disk/memory model cache. */
  async snapshot(probes?: DesktopWorkerProbeItem[]): Promise<WorkerRuntimeCatalogItem[]> {
    await this.ensureLoaded();
    const [resolvedProbes, acpLaunches] = await Promise.all([
      probes ? Promise.resolve(probes) : this.resolveInitialProbes(),
      this.loadAcpLaunches(),
    ]);
    if (probes) this.lastProbes = probes;
    const authStates = await this.ensureAuthProbed(resolvedProbes, false, { allowStaleWhileRevalidate: true });
    return buildWorkerRuntimeCatalog(
      this.nodeConfig(),
      resolvedProbes,
      this.cache,
      this.fresh,
      this.failed,
      await this.loadAcpLaunches(),
      authStates,
    );
  }

  /** Drop cached probe state when a custom ACP worker is removed from the node. */
  async removeRuntime(runtime: ExternalCliRuntime): Promise<void> {
    await this.ensureLoaded();
    this.bumpAuthGeneration(runtime);
    this.bumpCustomGeneration(runtime);
    this.fresh.delete(runtime);
    this.failed.delete(runtime);
    this.authCache.delete(runtime);
    this.lastProbes = this.lastProbes.filter(item => item.runtime !== runtime);
    if (Object.prototype.hasOwnProperty.call(this.cache.runtimes, runtime)) {
      delete this.cache.runtimes[runtime];
      await this.persist();
    }
  }

  /** Single-flight concurrent refresh for installed external CLI and custom ACP runtimes. */
  async refresh(
    probes?: DesktopWorkerProbeItem[],
    onlyRuntimes?: readonly ExternalCliRuntime[],
    options?: { forceAuth?: boolean },
  ): Promise<WorkerRuntimeCatalogItem[]> {
    await this.ensureLoaded();
    const [initialProbes, initialLaunches] = await Promise.all([
      probes ? Promise.resolve(probes) : this.probeExecutables(),
      this.loadAcpLaunches(),
    ]);
    this.lastProbes = initialProbes;
    const authStates = await this.ensureAuthProbed(initialProbes, options?.forceAuth ?? true);
    // Re-read custom ACP configs after potentially slow executable/auth probes so a superseded
    // refresh never spawns or commits stale config A over a newer config B.
    const acpLaunches = await this.loadAcpLaunches();
    const customConfigChanged = !probes && acpLaunches.some(launch => {
      const prev = initialLaunches.find(item => item.id === launch.id);
      return !prev || acpWorkerConfigFingerprint(prev) !== acpWorkerConfigFingerprint(launch);
    });
    const resolvedProbes = customConfigChanged ? await this.probeExecutables() : initialProbes;
    this.lastProbes = resolvedProbes;
    const probeFn = this.deps.probeCli ?? ((rt, exe, e, t) => probeExternalCliModels(rt, exe, e, t, this.deps.signal));
    const probeCustomFn = this.deps.probeCustomAcp;
    const timeoutMs = this.deps.timeoutMs ?? DEFAULT_CLI_MODEL_PROBE_TIMEOUT_MS;
    const acpTimeoutMs = this.deps.timeoutMs ?? DEFAULT_ACP_MODEL_PROBE_TIMEOUT_MS;
    const now = this.deps.now ?? (() => new Date());
    const env = this.probeEnv();
    const targetFilter = onlyRuntimes ? new Set<ExternalCliRuntime>(onlyRuntimes) : null;

    const builtinTargets = cliWorkerRuntimes.filter(rt => !targetFilter || targetFilter.has(rt));
    const customTargets = acpLaunches.filter(launch => !targetFilter || targetFilter.has(launch.id));

    await Promise.all([
      ...builtinTargets.map(async runtime => {
        const probe = resolvedProbes.find(item => item.runtime === runtime);
        const auth = authStates.get(runtime);
        if (!probe?.available || !probe.resolved_path || auth?.auth_status === 'unauthenticated') {
          this.fresh.delete(runtime);
          if (auth?.auth_status === 'unauthenticated') this.failed.add(runtime);
          else this.failed.delete(runtime);
          return;
        }
        const existing = this.inFlight.get(runtime);
        if (existing) {
          await existing;
          return;
        }
        const run = (async () => {
          const outcome = await probeFn(runtime, probe.resolved_path!, env, runtime === 'antigravity' ? acpTimeoutMs : timeoutMs).catch(() => null);
          if (outcome && outcome.models.length > 0) {
            const cleanedModes = outcome.available_modes ? cleanModeOptions(outcome.available_modes) : [];
            this.cache.runtimes[runtime] = {
              resolved_path: probe.resolved_path,
              default_model: outcome.default_model,
              models: cleanModelOptions(outcome.models),
              checked_at: now().toISOString(),
              ...(cleanedModes.length > 0 ? { available_modes: cleanedModes } : {}),
              ...(outcome.default_mode !== undefined ? { default_mode: outcome.default_mode } : {}),
            };
            this.fresh.add(runtime);
            this.failed.delete(runtime);
            await this.persist();
          } else {
            this.fresh.delete(runtime);
            this.failed.add(runtime);
          }
        })().finally(() => {
          if (this.inFlight.get(runtime) === run) this.inFlight.delete(runtime);
        });
        this.inFlight.set(runtime, run);
        await run;
      }),
      ...customTargets.map(async launch => {
        const runtime = launch.id;
        const probe = resolvedProbes.find(item => item.runtime === runtime);
        const fingerprint = acpWorkerConfigFingerprint(launch);
        const startGeneration = this.customGeneration.get(runtime) ?? 0;
        const isCurrentConfig = async () => {
          if ((this.customGeneration.get(runtime) ?? 0) !== startGeneration) return false;
          const latest = await this.loadAcpLaunches();
          const current = latest.find(item => item.id === runtime);
          return Boolean(current && acpWorkerConfigFingerprint(current) === fingerprint);
        };
        const privatePath = configuredWorkerPath(launch.env);
        const executable = privatePath === undefined ? probe?.resolved_path : await resolveWorkerExecutable(launch.command, privatePath);
        if (!probe?.available || !executable) {
          if (!(await isCurrentConfig())) return;
          this.cache.runtimes[runtime] = {
            resolved_path: null,
            default_model: null,
            models: [],
            checked_at: now().toISOString(),
            config_fingerprint: fingerprint,
            probe_outcome: 'not_found',
            probe_detail: probe?.detail ?? `未找到命令 ${launch.command}`,
          };
          this.fresh.delete(runtime);
          this.failed.add(runtime);
          await this.persist();
          return;
        }
        const flightKey = `${runtime}\0${fingerprint}`;
        const existing = this.inFlight.get(flightKey);
        if (existing) {
          await existing;
          return;
        }
        const run = (async () => {
          const mergedEnv = mergeCliEnvironment(env, launch.env);
          const secretValues = Object.values(launch.env);
          // Spawn failures and stderr can name just the selected PATH entry.
          if (privatePath !== undefined) secretValues.push(executable, ...privatePath.split(delimiter));
          const response = probeCustomFn
            ? await probeCustomFn(launch, executable, mergedEnv, acpTimeoutMs).catch(
                (error): AcpModelProbeOutcome => ({
                  outcome: 'handshake_failed',
                  default_model: null,
                  models: [],
                  detail: scrubProbeText(error instanceof Error ? error.message : String(error), secretValues),
                }),
              )
            : await probeAcpV1Models(executable, launch.args, mergedEnv, acpTimeoutMs, {
                signal: this.deps.signal,
                secretValues,
                mode: launch.mode ?? undefined,
              }).catch(
                (error): AcpModelProbeOutcome => ({
                  outcome: 'handshake_failed',
                  default_model: null,
                  models: [],
                  detail: scrubProbeText(error instanceof Error ? error.message : String(error), secretValues),
                }),
              );
          if (this.deps.signal?.aborted) return;
          if (!(await isCurrentConfig())) return;
          const outcome = safeAcpProbe(response, secretValues);
          const cleanedModes = outcome.available_modes ? cleanModeOptions(outcome.available_modes, secretValues) : [];
          this.cache.runtimes[runtime] = {
            resolved_path: probe.resolved_path,
            default_model: outcome.default_model,
            models: cleanModelOptions(outcome.models),
            checked_at: now().toISOString(),
            config_fingerprint: fingerprint,
            probe_outcome: outcome.outcome,
            ...(outcome.detail ? { probe_detail: scrubProbeText(outcome.detail, secretValues) } : {}),
            ...(cleanedModes.length > 0 ? { available_modes: cleanedModes } : {}),
            ...(cleanedModes.length > 0 || outcome.default_mode ? { default_mode: outcome.default_mode ?? null } : {}),
          };
          if (outcome.outcome === 'ready') {
            this.fresh.add(runtime);
            this.failed.delete(runtime);
          } else {
            this.fresh.delete(runtime);
            if (FAILED_ACP_PROBE_OUTCOMES.has(outcome.outcome)) {
              this.failed.add(runtime);
            } else {
              this.failed.delete(runtime);
            }
          }
          await this.persist();
        })().finally(() => {
          if (this.inFlight.get(flightKey) === run) this.inFlight.delete(flightKey);
        });
        this.inFlight.set(flightKey, run);
        await run;
      }),
    ]);

    return buildWorkerRuntimeCatalog(
      this.nodeConfig(),
      resolvedProbes,
      this.cache,
      this.fresh,
      this.failed,
      await this.loadAcpLaunches(),
      authStates,
    );
  }

  /** Merge models observed during a live worker handshake into the node-owned cache. */
  async observe(
    runtime: ExternalCliRuntime,
    models: readonly WorkerModelOption[],
    defaultModel: string | null,
    resolvedPath?: string | null,
    observedFingerprint?: string,
  ): Promise<boolean> {
    await this.ensureLoaded();
    const cleaned = cleanModelOptions(models);
    if (!cleaned.length) return false;
    const previous = this.cache.runtimes[runtime];
    let configFingerprint = previous?.config_fingerprint;
    if (isCustomAcpWorkerRuntime(runtime)) {
      const launches = await this.loadAcpLaunches();
      const matched = launches.find(item => item.id === runtime);
      if (!matched) return false;
      const currentFingerprint = acpWorkerConfigFingerprint(matched);
      // Fence custom ACP observations by launch config fingerprint so late handshakes from a
      // superseded configuration can never stamp the new config ready or overwrite its models.
      if (!observedFingerprint || observedFingerprint !== currentFingerprint) return false;
      if (!safeAcpSelection({models: cleaned, default_model: defaultModel}, Object.values(matched.env))) return false;
      configFingerprint = currentFingerprint;
    }
    const preserveModes = Boolean(
      isCustomAcpWorkerRuntime(runtime) &&
      previous &&
      configFingerprint &&
      previous.config_fingerprint === configFingerprint,
    );
    const nextEntry: CachedWorkerModelEntry = {
      resolved_path: resolvedPath ?? previous?.resolved_path ?? this.lastProbes.find(item => item.runtime === runtime)?.resolved_path ?? null,
      default_model: defaultModel ?? previous?.default_model ?? cleaned[0]!.id,
      models: cleaned,
      checked_at: (this.deps.now ?? (() => new Date()))().toISOString(),
      ...(configFingerprint ? { config_fingerprint: configFingerprint } : {}),
      ...(isCustomAcpWorkerRuntime(runtime) ? { probe_outcome: 'ready' as const } : {}),
      ...(preserveModes && previous?.available_modes?.length ? { available_modes: previous.available_modes } : {}),
      ...(preserveModes && previous?.default_mode !== undefined ? { default_mode: previous.default_mode } : {}),
    };
    const changed =
      !previous ||
      previous.default_model !== nextEntry.default_model ||
      previous.probe_outcome !== nextEntry.probe_outcome ||
      JSON.stringify(previous.models) !== JSON.stringify(nextEntry.models);
    this.cache.runtimes[runtime] = nextEntry;
    this.fresh.add(runtime);
    this.failed.delete(runtime);
    if (changed) await this.persist();
    return changed;
  }

  /** Record a scrubbed non-ready probe cache entry for a draft custom ACP engine saved with `skip_probe: true`. */
  async recordDraftProbe(
    runtime: CustomAcpWorkerRuntime,
    launch: ResolvedAcpWorkerLaunchConfig,
    options?: {
      outcome?: AcpDraftProbeOutcome;
      detail?: string;
    },
  ): Promise<WorkerRuntimeCatalogItem[]> {
    await this.ensureLoaded();
    this.bumpCustomGeneration(runtime);
    const probes = await this.probeExecutables();
    this.lastProbes = probes;
    const probe = probes.find(item => item.runtime === runtime);
    const fingerprint = acpWorkerConfigFingerprint(launch);
    const privatePath = configuredWorkerPath(launch.env);
    const executable = privatePath === undefined ? probe?.resolved_path : await resolveWorkerExecutable(launch.command, privatePath);
    const secretValues = Object.values(launch.env);
    if (privatePath !== undefined) {
      if (executable) secretValues.push(executable);
      secretValues.push(...privatePath.split(delimiter));
    }
    const outcome: AcpDraftProbeOutcome = options?.outcome ?? 'handshake_failed';
    const defaultDetail =
      outcome === 'auth_required'
        ? '尚未完成登录认证（已暂存配置，完成登录后请刷新模型或重新探测）'
        : outcome === 'timeout'
          ? '此前连接探测超时（已暂存配置，请检查引擎状态后重新探测）'
          : outcome === 'not_found'
            ? `未找到命令 ${launch.command}（已暂存配置）`
            : '尚未完成连接探测（已暂存配置，请重新探测后再启用）';
    const detail = scrubProbeText(options?.detail?.trim() || defaultDetail, secretValues);
    const now = this.deps.now ?? (() => new Date());
    this.cache.runtimes[runtime] = {
      resolved_path: probe?.resolved_path ?? null,
      default_model: null,
      models: [],
      checked_at: now().toISOString(),
      config_fingerprint: fingerprint,
      probe_outcome: outcome,
      probe_detail: detail,
    };
    this.fresh.delete(runtime);
    this.failed.add(runtime);
    await this.persist();
    return this.snapshot(probes);
  }

  /** Record an already-verified live ACP probe result without re-spawning the external CLI. */
  async recordVerifiedProbe(
    runtime: CustomAcpWorkerRuntime,
    launch: ResolvedAcpWorkerLaunchConfig,
    probe: CustomAcpWorkerProbeResult,
  ): Promise<WorkerRuntimeCatalogItem[]> {
    if (!probe.available || (probe.outcome !== 'ready' && probe.outcome !== 'no_models')) {
      throw new Error(`Cannot record non-available probe outcome "${probe.outcome}" as verified`);
    }
    await this.ensureLoaded();
    this.bumpCustomGeneration(runtime);
    const probes = await this.probeExecutables();
    this.lastProbes = probes;
    const currentProbe = probes.find(item => item.runtime === runtime);
    const fingerprint = acpWorkerConfigFingerprint(launch);
    const privatePath = configuredWorkerPath(launch.env);
    const executable =
      privatePath === undefined
        ? currentProbe?.resolved_path ?? probe.resolved_path
        : await resolveWorkerExecutable(launch.command, privatePath);
    const secretValues = Object.values(launch.env);
    if (privatePath !== undefined) {
      if (executable) secretValues.push(executable);
      secretValues.push(...privatePath.split(delimiter));
    }
    if (!safeAcpSelection(probe, secretValues)) throw new Error('Invalid ACP model selection');
    const cleanedModes = cleanModeOptions(probe.available_modes ?? [], secretValues);
    const scrubbedDetail = probe.detail ? scrubProbeText(probe.detail, secretValues) : undefined;
    const resolvedPath =
      privatePath !== undefined
        ? (executable ? launch.command : probe.resolved_path ?? null)
        : (currentProbe?.resolved_path ?? probe.resolved_path ?? null);
    this.cache.runtimes[runtime] = {
      resolved_path: resolvedPath,
      default_model: probe.default_model ?? null,
      models: cleanModelOptions(probe.models),
      checked_at: probe.checked_at || (this.deps.now ?? (() => new Date()))().toISOString(),
      config_fingerprint: fingerprint,
      probe_outcome: probe.outcome,
      ...(scrubbedDetail ? { probe_detail: scrubbedDetail } : {}),
      ...(cleanedModes.length > 0 ? { available_modes: cleanedModes } : {}),
      ...(cleanedModes.length > 0 || probe.default_mode ? { default_mode: probe.default_mode ?? null } : {}),
    };
    if (probe.outcome === 'ready') {
      this.fresh.add(runtime);
    } else {
      this.fresh.delete(runtime);
    }
    this.failed.delete(runtime);
    await this.persist();
    return this.snapshot(probes);
  }

  /** Refresh executable snapshot after a metadata-only ACP edit (display name / disable) without spawning a live probe. */
  async syncAfterMetadataEdit(): Promise<WorkerRuntimeCatalogItem[]> {
    await this.ensureLoaded();
    const probes = await this.probeExecutables();
    this.lastProbes = probes;
    return this.snapshot(probes);
  }
}

/** Decide whether a custom ACP upsert is a metadata-only or disable-only edit that may skip live probing. */
export function shouldSkipAcpSaveProbe(
  existing: StoredAcpWorkerConfig | undefined,
  currentlyEnabled: boolean,
  input: CustomAcpWorkerUpsertInput,
): boolean {
  if (!existing) return false;
  if (input.enable === true && !currentlyEnabled) return false;
  if (input.command !== existing.command) return false;
  if (input.args.length !== existing.args.length) return false;
  for (let i = 0; i < input.args.length; i++) {
    if (input.args[i] !== existing.args[i]) return false;
  }
  const nextMode = input.mode ?? undefined;
  const prevMode = existing.mode ?? undefined;
  if (nextMode !== prevMode) return false;
  if (input.env_updates && input.env_updates.length > 0) return false;
  const displayNameChanged = input.display_name !== existing.display_name;
  const disablingNow = input.enable === false && currentlyEnabled;
  return displayNameChanged || disablingNow;
}

/** Compute the exact launch config fingerprint that `probeAcpWorkerDraft` probes for a candidate ACP upsert. */
export function computeCandidateAcpFingerprint(
  runtimeId: CustomAcpWorkerRuntime,
  input: CustomAcpWorkerUpsertInput,
  existingLaunches?: readonly ResolvedAcpWorkerLaunchConfig[],
): string {
  const matched = existingLaunches?.find(item => item.id === runtimeId);
  const mergedEnv: Record<string, string> = { ...(matched?.env ?? {}) };
  for (const update of input.env_updates ?? []) {
    if (update.value === null) {
      delete mergedEnv[update.key];
    } else {
      mergedEnv[update.key] = update.value;
    }
  }
  return acpWorkerConfigFingerprint({
    id: runtimeId,
    display_name: input.display_name,
    command: input.command,
    args: [...input.args],
    ...(input.mode ? { mode: input.mode } : {}),
    env: mergedEnv,
  });
}

/** Run a read-only zero-token ACP v1 probe without modifying node config, secrets, or disk cache. */
export async function probeAcpWorkerDraft(options: {
  input: CustomAcpWorkerProbeInput;
  existingLaunches?: readonly ResolvedAcpWorkerLaunchConfig[];
  workerPath?: string;
  baseEnv: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  now?: () => Date;
  probeCustomAcp?: WorkerModelProberDeps['probeCustomAcp'];
}): Promise<CustomAcpWorkerProbeResult> {
  let normalized: CustomAcpWorkerProbeInput;
  try {
    normalized = normalizeCustomAcpWorkerProbe(options.input);
  } catch (error) {
    throw Object.assign(
      new Error(error instanceof Error ? error.message : 'Invalid custom ACP worker probe configuration'),
      { error_code: 'invalid_acp_worker' },
    );
  }
  const matched = normalized.runtime_id
    ? options.existingLaunches?.find(item => item.id === normalized.runtime_id)
    : undefined;
  const mergedWorkerEnv: Record<string, string> = { ...(matched?.env ?? {}) };
  for (const update of normalized.env_updates ?? []) {
    if (update.value === null) {
      delete mergedWorkerEnv[update.key];
    } else {
      mergedWorkerEnv[update.key] = update.value;
    }
  }
  const now = options.now ?? (() => new Date());
  const privatePath = configuredWorkerPath(mergedWorkerEnv);
  const explicitEmptyPath = options.workerPath !== undefined && options.workerPath.trim() === '';
  const defaultSearchPath = explicitEmptyPath
    ? ''
    : buildServicePath({
        configuredPath: options.workerPath,
        basePath: cliSearchPath(options.baseEnv),
      });
  const executable = await resolveWorkerExecutable(normalized.command, privatePath ?? defaultSearchPath);
  const publicResolvedPath = executable && privatePath !== undefined ? normalized.command : executable;
  if (!executable) {
    return {
      outcome: 'not_found',
      available: false,
      resolved_path: null,
      detail: `未找到命令 ${normalized.command}`,
      default_model: null,
      models: [],
      available_modes: [],
      default_mode: null,
      checked_at: now().toISOString(),
    };
  }
  const mergedEnv = mergeCliEnvironment(options.baseEnv, mergedWorkerEnv);
  const secretValues = Object.values(mergedWorkerEnv);
  if (privatePath !== undefined) secretValues.push(executable, ...privatePath.split(delimiter));
  const timeoutMs = options.timeoutMs ?? DEFAULT_ACP_MODEL_PROBE_TIMEOUT_MS;
  const ephemeralLaunch: ResolvedAcpWorkerLaunchConfig = {
    id: normalized.runtime_id ?? 'acp:probe',
    display_name: matched?.display_name ?? normalized.command,
    command: normalized.command,
    args: [...normalized.args],
    ...(normalized.mode ? { mode: normalized.mode } : {}),
    env: mergedWorkerEnv,
  };
  const response = options.probeCustomAcp
    ? await options.probeCustomAcp(ephemeralLaunch, executable, mergedEnv, timeoutMs).catch(
        (error): AcpModelProbeOutcome => ({
          outcome: 'handshake_failed',
          default_model: null,
          models: [],
          detail: scrubProbeText(error instanceof Error ? error.message : String(error), secretValues),
        }),
      )
    : await probeAcpV1Models(executable, normalized.args, mergedEnv, timeoutMs, {
        signal: options.signal,
        secretValues,
        mode: normalized.mode ?? undefined,
      }).catch(
        (error): AcpModelProbeOutcome => ({
          outcome: 'handshake_failed',
          default_model: null,
          models: [],
          detail: scrubProbeText(error instanceof Error ? error.message : String(error), secretValues),
        }),
      );
  const outcome = safeAcpProbe(response, secretValues);
  const available = outcome.outcome === 'ready' || outcome.outcome === 'no_models';
  const defaultDetail =
    outcome.outcome === 'ready'
      ? `已检测到 · ${publicResolvedPath ?? normalized.command}`
      : outcome.outcome === 'no_models'
        ? 'ACP v1 握手成功；未上报可选模型列表，派工时将使用引擎默认模型'
        : 'ACP v1 探测失败';
  return {
    outcome: outcome.outcome,
    available,
    resolved_path: publicResolvedPath,
    detail: outcome.detail ? scrubProbeText(outcome.detail, secretValues) : defaultDetail,
    default_model: outcome.default_model ?? null,
    models: cleanModelOptions(outcome.models),
    available_modes: cleanModeOptions(outcome.available_modes ?? [], secretValues),
    default_mode: outcome.default_mode ?? null,
    checked_at: now().toISOString(),
  };
}
