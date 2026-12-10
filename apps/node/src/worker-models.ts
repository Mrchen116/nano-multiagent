/** Zero-token local CLI model probing, disk cache persistence, and catalog projection. */

import { type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import {
  cliWorkerRuntimes,
  normalizeNodeWorkerRuntimes,
  type CliAuthStatus,
  type CliUnreadyReason,
  type DesktopWorkerProbeItem,
  type RegisteredDshModelDescriptor,
  type WorkerModelOption,
  type WorkerModelProbeStatus,
  type WorkerRuntime,
  type WorkerRuntimeCatalogItem,
} from '@nano/product-contracts';
import {
  DEFAULT_CLI_AUTH_PROBE_TIMEOUT_MS,
  probeCliAuthStatus,
  spawnWindowsSafe,
  type CliAuthProbeOutcome,
} from '@nano/cli-runtime';
import { atomicPrivate } from './lifecycle.js';
import type { NodeConfigurationFile } from './configuration.js';
import { defaultReasoning, supportedReasoningLevels } from './providers.js';

export const DEFAULT_CLI_MODEL_PROBE_TIMEOUT_MS = 8_000;

export interface CachedWorkerModelEntry {
  resolved_path: string | null;
  default_model: string | null;
  models: WorkerModelOption[];
  checked_at: string;
}

export interface WorkerModelsCacheFile {
  version: 1;
  runtimes: Partial<Record<Exclude<WorkerRuntime, 'dsh'>, CachedWorkerModelEntry>>;
}

export interface CliModelProbeOutcome {
  default_model: string | null;
  models: WorkerModelOption[];
}

export type ExternalCliRuntime = Exclude<WorkerRuntime, 'dsh'>;

export interface WorkerModelProberDeps {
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
  timeoutMs?: number;
  authTimeoutMs?: number;
  authCacheTtlMs?: number;
  now?: () => Date;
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

/** Read persisted worker model snapshot cache; returns empty structure when missing or corrupt. */
export async function readWorkerModelsCache(ownerRoot: string): Promise<WorkerModelsCacheFile> {
  try {
    const raw = await readFile(workerModelsCachePath(ownerRoot), 'utf8');
    const parsed = JSON.parse(raw) as Partial<WorkerModelsCacheFile>;
    if (parsed && parsed.version === 1 && parsed.runtimes && typeof parsed.runtimes === 'object') {
      const runtimes: WorkerModelsCacheFile['runtimes'] = {};
      for (const rt of cliWorkerRuntimes) {
        const entry = parsed.runtimes[rt];
        if (!entry || typeof entry !== 'object') continue;
        const models = Array.isArray(entry.models)
          ? cleanModelOptions(entry.models as WorkerModelOption[])
          : [];
        const checkedAt = typeof entry.checked_at === 'string' ? entry.checked_at : new Date(0).toISOString();
        runtimes[rt] = {
          resolved_path: typeof entry.resolved_path === 'string' ? entry.resolved_path : null,
          default_model: typeof entry.default_model === 'string' && entry.default_model.trim() ? entry.default_model.trim() : null,
          models,
          checked_at: checkedAt,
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

function killQuietly(proc: ChildProcess | undefined): void {
  if (!proc || proc.exitCode !== null || proc.killed) return;
  try {
    proc.kill('SIGTERM');
  } catch {
    // Ignore exit race.
  }
  const force = setTimeout(() => {
    if (proc.exitCode === null && !proc.killed) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // Ignore exit race.
      }
    }
  }, 500);
  force.unref();
}

function spawnForProbe(executable: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  return spawnWindowsSafe(executable, args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

function probeJsonRpcCli(
  executable: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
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
      killQuietly(proc);
      resolvePromise(value);
    };

    const proc = spawnForProbe(executable, args, cwd, env);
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
): Promise<CliModelProbeOutcome | null> {
  return probeJsonRpcCli(executable, ['app-server', '--listen', 'stdio://'], tmpdir(), env, timeoutMs, async (request, notify) => {
    await request('initialize', {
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
    return { default_model: resolvedDefaultModel, models: adjustedModels };
  });
}

function probeClaudeModels(
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<CliModelProbeOutcome | null> {
  return new Promise<CliModelProbeOutcome | null>(resolvePromise => {
    let settled = false;
    const finish = (value: CliModelProbeOutcome | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rl?.close();
      killQuietly(proc);
      resolvePromise(value);
    };

    const args = ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json'];
    const proc = spawnForProbe(executable, args, tmpdir(), env);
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

async function probeAntigravityModels(
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<CliModelProbeOutcome | null> {
  const probeDir = await mkdtemp(join(tmpdir(), 'nano-agy-probe-'));
  try {
    const agyEnv: NodeJS.ProcessEnv = {
      ...env,
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      NO_COLOR: '1',
      PYTHONUNBUFFERED: '1',
    };
    return await probeJsonRpcCli(executable, ['acp', '--process-per-session'], probeDir, agyEnv, timeoutMs, async request => {
      await request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'nano-multiagent', version: '0.1.0' },
      });
      const setup = await request('session/new', { cwd: probeDir, mcpServers: [] });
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
      if (!models.length) return null;
      return { default_model: defaultModel ?? models[0]!.id, models };
    });
  } finally {
    await rm(probeDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Default zero-token CLI model prober dispatching to each runtime's native protocol. */
export async function probeExternalCliModels(
  runtime: ExternalCliRuntime,
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = DEFAULT_CLI_MODEL_PROBE_TIMEOUT_MS,
): Promise<CliModelProbeOutcome | null> {
  if (runtime === 'codex') return probeCodexModels(executable, env, timeoutMs);
  if (runtime === 'claude') return probeClaudeModels(executable, env, timeoutMs);
  return probeAntigravityModels(executable, env, timeoutMs);
}

/** Project node-registered DSH models for runtime validation and catalog display. */
export function registeredDshModelDescriptors(node: NodeConfigurationFile): RegisteredDshModelDescriptor[] {
  return node.llm.providers.flatMap(provider =>
    provider.models.map(model => {
      const effort = defaultReasoning(model);
      const efforts = supportedReasoningLevels(model);
      return {
        name: model.name,
        provider: provider.name,
        model: model.id ?? model.name,
        display_name: model.display_name ?? model.id ?? model.name,
        ...(effort ? { reasoningEffort: effort === 'none' ? 'off' : effort } : {}),
        ...(efforts && efforts.length > 0 ? { reasoningEfforts: efforts } : {}),
      };
    }),
  );
}

/** Merge node configuration, local executable probes, and cached CLI models into a unified catalog. */
export function buildWorkerRuntimeCatalog(
  node: NodeConfigurationFile,
  probes: readonly DesktopWorkerProbeItem[],
  cache: WorkerModelsCacheFile,
  freshRuntimes: ReadonlySet<ExternalCliRuntime> = new Set(),
  failedRuntimes: ReadonlySet<ExternalCliRuntime> = new Set(),
  authStates: ReadonlyMap<ExternalCliRuntime, CliAuthProbeOutcome> = new Map(),
): WorkerRuntimeCatalogItem[] {
  const enabledSet = new Set<WorkerRuntime>(
    normalizeNodeWorkerRuntimes(node.gateway?.worker_runtimes, node.gateway?.worker_runtime),
  );
  const probeByRuntime = new Map<WorkerRuntime, DesktopWorkerProbeItem>(probes.map(item => [item.runtime, item]));
  const dshModels: WorkerModelOption[] = node.llm.providers.flatMap(provider =>
    provider.models.map(model => {
      const efforts = supportedReasoningLevels(model);
      const defaultEffort = defaultReasoning(model);
      return {
        id: model.name,
        display_name: model.display_name ?? model.id ?? model.name,
        ...(model.name === node.llm.default_model ? { is_default: true } : {}),
        ...(efforts && efforts.length > 0 ? { reasoning_efforts: efforts } : {}),
        ...(defaultEffort ? { default_reasoning_effort: defaultEffort } : {}),
      };
    }),
  );

  const items: WorkerRuntimeCatalogItem[] = [];
  for (const runtime of ['dsh', ...cliWorkerRuntimes] as const) {
    const probe = probeByRuntime.get(runtime);
    const enabled = enabledSet.has(runtime);
    if (runtime === 'dsh') {
      const hasApi = dshModels.length > 0;
      items.push({
        runtime: 'dsh',
        enabled,
        available: true,
        resolved_path: probe?.resolved_path ?? process.execPath,
        detail: probe?.detail ?? '内置受管 DSH 运行时已就绪',
        model_probe_status: 'ready',
        default_model: node.llm.default_model || dshModels[0]?.id || null,
        models: dshModels,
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

    items.push({
      runtime,
      enabled,
      available,
      resolved_path: probe?.resolved_path ?? null,
      detail: probe?.detail ?? `未在当前 PATH 中找到 ${runtime === 'antigravity' ? 'agy' : runtime}`,
      model_probe_status: modelProbeStatus,
      default_model: defaultModel,
      models,
      checked_at: checkedAt,
      auth_status: authStatus,
      ready_for_main: readyForMain,
      unready_reason: unreadyReason,
      auth_checked_at: authCheckedAt,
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
  private readonly inFlight = new Map<ExternalCliRuntime, Promise<void>>();
  private writeChain: Promise<void> = Promise.resolve();
  private lastProbes: DesktopWorkerProbeItem[] = [];

  constructor(
    private readonly ownerRoot: () => string,
    private readonly nodeConfig: () => NodeConfigurationFile,
    private readonly probeExecutables: () => Promise<DesktopWorkerProbeItem[]>,
    private readonly probeEnv: () => NodeJS.ProcessEnv,
    private readonly deps: WorkerModelProberDeps = {},
  ) {}

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.cache = await readWorkerModelsCache(this.ownerRoot());
    this.loaded = true;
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
  ): Promise<Map<ExternalCliRuntime, CliAuthProbeOutcome>> {
    const now = this.deps.now ?? (() => new Date());
    const nowMs = now().getTime();
    const ttlMs = this.deps.authCacheTtlMs ?? 60_000;
    const authTimeoutMs = this.deps.authTimeoutMs ?? DEFAULT_CLI_AUTH_PROBE_TIMEOUT_MS;
    const probeAuthFn = this.deps.probeAuth ?? ((rt, exe, e, t) => probeCliAuthStatus(rt, exe, e, t, now));
    const env = this.probeEnv();
    let cacheEvicted = false;

    await Promise.all(
      cliWorkerRuntimes.map(async runtime => {
        const probe = probes.find(item => item.runtime === runtime);
        if (!probe?.available || !probe.resolved_path) {
          this.authCache.delete(runtime);
          return;
        }
        const existing = this.authCache.get(runtime);
        if (!force && existing && existing.resolvedPath === probe.resolved_path && nowMs - existing.checkedAtMs < ttlMs) {
          return;
        }
        const outcome = await probeAuthFn(runtime, probe.resolved_path, env, authTimeoutMs).catch(
          (): CliAuthProbeOutcome => ({
            auth_status: 'unknown',
            detail: `${runtime} auth probe failed`,
            checked_at: new Date(nowMs).toISOString(),
          }),
        );
        this.authCache.set(runtime, { outcome, checkedAtMs: nowMs, resolvedPath: probe.resolved_path });
        if (outcome.auth_status === 'unauthenticated') {
          this.fresh.delete(runtime);
          this.failed.add(runtime);
          if (this.cache.runtimes[runtime]) {
            delete this.cache.runtimes[runtime];
            cacheEvicted = true;
          }
        }
      }),
    );

    if (cacheEvicted) {
      await this.persist();
    }

    return new Map([...this.authCache.entries()].map(([rt, entry]) => [rt, entry.outcome]));
  }

  /** Probe zero-token auth readiness for one runtime directly (used by CliMainRuntime failure confirmation). */
  async probeRuntimeAuth(runtime: ExternalCliRuntime): Promise<CliAuthStatus> {
    const probes = this.lastProbes.length ? this.lastProbes : await this.probeExecutables();
    this.lastProbes = probes;
    const map = await this.ensureAuthProbed(probes, true);
    return map.get(runtime)?.auth_status ?? 'unknown';
  }

  /** Fast catalog snapshot using short-lived (<=60s) zero-token auth check + disk/memory model cache. */
  async snapshot(probes?: DesktopWorkerProbeItem[]): Promise<WorkerRuntimeCatalogItem[]> {
    await this.ensureLoaded();
    const resolvedProbes = probes ?? (this.lastProbes.length ? this.lastProbes : await this.probeExecutables());
    this.lastProbes = resolvedProbes;
    const authStates = await this.ensureAuthProbed(resolvedProbes, false);
    return buildWorkerRuntimeCatalog(this.nodeConfig(), resolvedProbes, this.cache, this.fresh, this.failed, authStates);
  }

  /** Single-flight concurrent refresh (always re-running zero-token auth probes before model probes). */
  async refresh(probes?: DesktopWorkerProbeItem[]): Promise<WorkerRuntimeCatalogItem[]> {
    await this.ensureLoaded();
    const resolvedProbes = probes ?? (await this.probeExecutables());
    this.lastProbes = resolvedProbes;
    const authStates = await this.ensureAuthProbed(resolvedProbes, true);
    const probeFn = this.deps.probeCli ?? probeExternalCliModels;
    const timeoutMs = this.deps.timeoutMs ?? DEFAULT_CLI_MODEL_PROBE_TIMEOUT_MS;
    const now = this.deps.now ?? (() => new Date());
    const env = this.probeEnv();

    await Promise.all(
      cliWorkerRuntimes.map(async runtime => {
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
          const outcome = await probeFn(runtime, probe.resolved_path!, env, timeoutMs).catch(() => null);
          if (outcome && outcome.models.length > 0) {
            this.cache.runtimes[runtime] = {
              resolved_path: probe.resolved_path,
              default_model: outcome.default_model,
              models: cleanModelOptions(outcome.models),
              checked_at: now().toISOString(),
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
    );

    return buildWorkerRuntimeCatalog(this.nodeConfig(), resolvedProbes, this.cache, this.fresh, this.failed, authStates);
  }

  /** Merge models observed during a live worker handshake into the node-owned cache. */
  async observe(
    runtime: ExternalCliRuntime,
    models: readonly WorkerModelOption[],
    defaultModel: string | null,
    resolvedPath?: string | null,
  ): Promise<boolean> {
    await this.ensureLoaded();
    const cleaned = cleanModelOptions(models);
    if (!cleaned.length) return false;
    const previous = this.cache.runtimes[runtime];
    const nextEntry: CachedWorkerModelEntry = {
      resolved_path: resolvedPath ?? previous?.resolved_path ?? this.lastProbes.find(item => item.runtime === runtime)?.resolved_path ?? null,
      default_model: defaultModel ?? previous?.default_model ?? cleaned[0]!.id,
      models: cleaned,
      checked_at: (this.deps.now ?? (() => new Date()))().toISOString(),
    };
    const changed =
      !previous ||
      previous.default_model !== nextEntry.default_model ||
      JSON.stringify(previous.models) !== JSON.stringify(nextEntry.models);
    this.cache.runtimes[runtime] = nextEntry;
    this.fresh.add(runtime);
    this.failed.delete(runtime);
    if (changed) await this.persist();
    return changed;
  }
}
