import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InspectionError, RpcError, type ConfigurationInspector } from '@nano/dsh-integration/client';
import { inspectionTimeouts, type DesktopWorkerProbeItem } from '@nano/product-contracts';
import { createAgentConfiguration } from '../src/agent-configuration-service.js';
import { HostHealth } from '../src/host-diagnostics.js';
import { CapabilityRequests } from '../src/capability-requests.js';
import { NodeConfiguration, type NodeConfigurationFile } from '../src/configuration.js';
import {
  readWorkerModelsCache,
  WorkerModelCatalogManager,
  type CliAuthProbeOutcome,
} from '../src/worker-models.js';

const temps: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  while (temps.length) await rm(temps.pop()!, { recursive: true, force: true });
});

async function makeNodeConfig(dir: string) {
  const configPath = join(dir, 'node.json');
  await writeFile(configPath, JSON.stringify({
    node: { node_id: 'node-1', node_name: 'Test Node', user_id: 'owner-1' },
    im_service: { url: 'http://127.0.0.1:8011', token: 'tok' },
    agents: [
      { agent_id: 'a1', workspace_root: join(dir, 'ws'), skills: [], skills_selection_mode: 'explicit_denylist' },
    ],
    llm: {
      default_model: 'p/m1',
      providers: [
        {
          name: 'p',
          base_url: 'http://127.0.0.1:9',
          models: [
            { name: 'p/m1', id: 'm1' },
            { name: 'p/m2', id: 'm2' },
          ],
        },
      ],
    },
  }));
  return NodeConfiguration.read(configPath);
}

it('observes structured and thrown configuration.prepare failures, then clears on successful validation', async () => {
  const home = await mkdtemp(join(tmpdir(),'nano-validate-'));
  temps.push(home);
  const configuration = await makeNodeConfig(home);
  const health = new HostHealth(configuration);
  const request = vi.fn()
    .mockResolvedValueOnce({ready:false,error_code:'catalog_timeout',message:'private'})
    .mockRejectedValueOnce(new RpcError(-32000,'private',{diagnostic_code:'catalog_busy'}))
    .mockResolvedValueOnce({ready:true});
  const {operations} = createAgentConfiguration({
    home,configuration,health,agents:[],hosts:{runtime:{request}},recovery:{},
    store:{lifecycle:{snapshot:()=>undefined}},heartbeat:{release:vi.fn()},
    paRuntime:{proactive:{release:vi.fn()}},reportError:vi.fn(),
  } as unknown as Parameters<typeof createAgentConfiguration>[0]);
  // Exercise the service's real validation callback without committing a new configuration.
  const prepare = operations['options'].prepare!;
  const agent = configuration.current('a1')!;
  const check = (id:string)=>prepare(agent,{operation_id:id,agent,candidate_fingerprint:'test',expected_previous_fingerprint:'prev'});
  try {
    await expect(check('first')).resolves.toMatchObject({ready:false,error_code:'catalog_timeout'});
    expect(health.inspections).toEqual([{operation:'validation',reason:'timeout',agent_id:'a1'}]);
    await expect(check('second')).resolves.toMatchObject({ready:false,error_code:'catalog_busy'});
    expect(health.inspections).toEqual([{operation:'validation',reason:'busy',agent_id:'a1'}]);
    await expect(check('third')).resolves.toMatchObject({ready:true});
    expect(request.mock.calls.map(([method])=>method)).toEqual(Array(3).fill('configuration.prepare'));
    expect(health.inspections).toEqual([]);
  } finally {
    await operations.close();
  }
});

describe('refactor-1019 CapabilityRequests resident fast path & strict fallback discipline', () => {
  it('prefers residentCatalog, populates modelReasoningCache, and falls back only on ineligible/unavailable errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-1019-cap-'));
    temps.push(dir);
    const configuration = await makeNodeConfig(dir);

    const residentCatalog = vi.fn().mockResolvedValue({
      tools: [{ name: 'read', description: 'Read file' }],
      skills: [],
      workflows: [],
      model_reasoning: { 'p\u0000m2': { default: 'medium', levels: ['low', 'medium', 'high'] } },
    });
    const inspect = vi.fn().mockResolvedValue({
      tools: [{ name: 'bash', description: 'Shell' }],
      skills: [],
      workflows: [],
    });
    const inspector = { inspect } as unknown as ConfigurationInspector;

    const health = new HostHealth(configuration);
    const requests = new CapabilityRequests({
      health, configuration,
      inspector,
      residentCatalog,
      packageManager: undefined as never,
      workerCatalogSnapshot: async () => [{ runtime: 'dsh', label: 'DSH', available: true, configured: true, status: 'ready' }] as never,
    });

    // 1) Resident path succeeds -> zero inspector.inspect calls, modelReasoningCache populated.
    let replied: unknown;
    await requests.catalog(
      { agent_id: 'a1' },
      { requestId: 'req-resident', deadlineAt: Date.now() + 10_000 },
      async value => { replied = value; },
    );
    expect(residentCatalog).toHaveBeenCalledTimes(1);
    expect(inspect).not.toHaveBeenCalled();
    expect(replied).toMatchObject({ agent_id: 'a1' });

    const models = await requests.modelCatalog();
    expect(models.models.find(m => m.name === 'p/m2')?.reasoning).toEqual({
      kind: 'selectable',
      default: 'medium',
      levels: ['low', 'medium', 'high'],
    });

    // 2) Fallback on RpcError(resident_catalog_ineligible) preserves requestId/deadlineAt/signal propagation/nodeCatalog.
    const ineligibleError = new RpcError(-32000, 'ineligible', {
      diagnostic_code: 'resident_catalog_ineligible',
    });
    residentCatalog.mockRejectedValueOnce(ineligibleError);
    let capturedSignal: AbortSignal | undefined;
    inspect.mockImplementationOnce(async (_input, signal?: AbortSignal) => {
      capturedSignal = signal;
      return { tools: [{ name: 'bash', description: 'Shell' }], skills: [], workflows: [] };
    });
    const deadlineAt = Date.now() + 12_345;
    await requests.catalog(
      { agent_id: 'a1' },
      { requestId: 'req-fallback', deadlineAt },
      async () => {},
    );
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(inspect.mock.calls[0]?.[0]).toMatchObject({
      method: 'catalog',
      requestId: 'req-fallback',
      deadlineAt,
      nodeCatalog: false,
    });
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal?.aborted).toBe(false);

    // 3) Fallback when residentCatalog returns undefined (partition unavailable).
    residentCatalog.mockResolvedValueOnce(undefined);
    await requests.catalog(
      { agent_id: 'a1' },
      { requestId: 'req-unavail', deadlineAt: Date.now() + 10_000 },
      async () => {},
    );
    expect(inspect).toHaveBeenCalledTimes(2);

    expect(health.inspections).toEqual([]);
    // 4) Must NOT fall back on catalog_cancelled / catalog_timeout / catalog_busy / catalog_cleanup_failed
    //    (both InspectionError and RpcError with diagnostic_code).
    for (const code of ['catalog_cancelled', 'catalog_timeout', 'catalog_busy', 'catalog_cleanup_failed'] as const) {
      for (const err of [
        new InspectionError(code, `failed: ${code}`),
        new RpcError(-32000, `rpc failed: ${code}`, { diagnostic_code: code }),
      ]) {
        residentCatalog.mockRejectedValueOnce(err);
        let errReply: unknown;
        await requests.catalog(
          { agent_id: 'a1' },
          { requestId: `req-${code}`, deadlineAt: Date.now() + 10_000 },
          async value => { errReply = value; },
        );
        if (code === 'catalog_cancelled') {
          expect(errReply).toBeUndefined();
          expect(health.inspections).toEqual([]);
        } else {
          expect(errReply).toMatchObject({ error_code: code });
          if (code === 'catalog_busy' || code === 'catalog_timeout') {
            expect(health.inspections).toEqual([{operation:'catalog',agent_id:'a1',reason:code.slice(8)}]);
          }
        }
      }
    }
    expect(inspect).toHaveBeenCalledTimes(2);

    // 5) Prompt preview routes through ConfigurationInspector (which owns the resident preview worker) and never calls residentCatalog.
    inspect.mockResolvedValueOnce({ prompt: 'system prompt text', section_count: 3 });
    let previewReply: unknown;
    await requests.preview(
      { agent_id: 'a1' },
      { requestId: 'req-preview', deadlineAt: Date.now() + 10_000 },
      async value => { previewReply = value; },
    );
    expect(inspect).toHaveBeenCalledTimes(3);
    expect(inspect.mock.calls[2]?.[0]).toMatchObject({ method: 'preview', requestId: 'req-preview' });
    expect(previewReply).toMatchObject({ preview: { prompt: 'system prompt text', section_count: 3 } });
    expect(health.inspections).toEqual([{operation:'catalog',agent_id:'a1',reason:'busy'}]);
    await requests.catalog({agent_id:'a1'}, {requestId:'recheck'}, async () => {});
    expect(health.inspections).toEqual([]);

    // A creation preview has no persisted agent. A different draft is not a retry.
    const createPreview = async (hint:string, workspace:string) => requests.preview(
      {agent_id_hint:hint,workspace_root:join(dir,workspace)},
      {requestId:'preview-' + hint}, async () => {},
    );
    inspect.mockRejectedValueOnce(new InspectionError('catalog_timeout','private preview error'));
    await createPreview('draft-a','private-a');
    await createPreview('draft-b','private-b');
    await createPreview('draft-a','private-b');
    expect(health.inspections).toEqual([{operation:'preview',reason:'timeout'}]);
    await createPreview('draft-a','private-a');
    expect(health.inspections).toEqual([]);

    const entered = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<never>();
    inspect.mockImplementationOnce(() => { entered.resolve(); return pending.promise; });
    const firstDraft = createPreview('draft-a','private-a');
    await entered.promise;
    await createPreview('draft-b','private-b');
    pending.reject(new InspectionError('catalog_timeout','late draft failure'));
    await firstDraft;
    expect(health.inspections).toEqual([{operation:'preview',reason:'timeout'}]);
    await createPreview('draft-a','private-a');
    expect(health.inspections).toEqual([]);

    const late = health.begin('validation','a1')!;
    health.begin('validation','a1')!('catalog_timeout');
    late();
    health.begin('validation')!();
    expect(health.inspections).toEqual([{operation:'validation',agent_id:'a1',reason:'timeout'}]);
    configuration.value.agents = configuration.value.agents.map(a=>({...a}));
    expect(health.inspections).toEqual([]);
    expect(health.begin('validation','unknown')).toBeUndefined();
  });

  it('fails fast with catalog_timeout when residentCatalog exceeds the tightened resident timeout budget', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-resident-timeout-'));
    temps.push(dir);
    const configuration = await makeNodeConfig(dir);
    const entered = Promise.withResolvers<void>();
    const residentCatalog = vi.fn(() => {
      entered.resolve();
      return new Promise<never>(() => {});
    });
    const inspect = vi.fn();
    const inspector = { inspect } as unknown as ConfigurationInspector;
    const requests = new CapabilityRequests({
      configuration,
      inspector,
      residentCatalog,
      packageManager: undefined as never,
    });

    vi.useFakeTimers();
    let replied: unknown;
    const pending = requests.catalog(
      { agent_id: 'a1' },
      { requestId: 'req-hang', deadlineAt: Date.now() + 180_000 },
      async value => { replied = value; },
    );
    // Workspace creation is real async I/O. The resident timer is armed just before the probe.
    await entered.promise;
    const { residentMs } = inspectionTimeouts(process.platform === 'win32');
    await vi.advanceTimersByTimeAsync(residentMs - 1);
    expect(replied).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(replied).toMatchObject({ error_code: 'catalog_timeout' });
    expect(inspect).not.toHaveBeenCalled();
  });

  it('replies promptly with catalog_timeout on deadline abort even when inspector cleanup or worker probes hang', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-deadline-race-'));
    temps.push(dir);
    const configuration = await makeNodeConfig(dir);
    const inspect = vi.fn(() => new Promise<never>(() => {}));
    const inspector = { inspect } as unknown as ConfigurationInspector;
    const requests = new CapabilityRequests({
      configuration,
      inspector,
      residentCatalog: async () => undefined,
      workerCatalogSnapshot: () => new Promise<never>(() => {}),
      packageManager: undefined as never,
    });

    vi.useFakeTimers();
    let replied: unknown;
    const pending = requests.catalog(
      { agent_id: 'a1' },
      { requestId: 'req-hung-cleanup', deadlineAt: Date.now() + 5_000 },
      async value => { replied = value; },
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await pending;
    expect(replied).toMatchObject({ error_code: 'catalog_timeout' });
  });

  it('waits for a starting resident partition past residentMs within deadlineAt and avoids orphaned RPCs on abort', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-starting-resident-'));
    temps.push(dir);
    const configuration = await makeNodeConfig(dir);
    const inspect = vi.fn();
    const inspector = { inspect } as unknown as ConfigurationInspector;

    // 1) Partition takes longer than residentMs to finish starting, still well inside deadlineAt -> succeeds on resident without premature timeout.
    const startGate = Promise.withResolvers<void>();
    const residentCatalog = vi.fn().mockResolvedValue({
      tools: [{ name: 'read', description: 'Read file' }],
      skills: [],
      workflows: [],
    });
    const requests = new CapabilityRequests({
      configuration,
      inspector,
      waitForResidentPartition: () => startGate.promise,
      residentCatalog,
      packageManager: undefined as never,
    });

    vi.useFakeTimers();
    let replied: unknown;
    const { residentMs } = inspectionTimeouts(process.platform === 'win32');
    const pending = requests.catalog(
      { agent_id: 'a1' },
      { requestId: 'req-starting-ok', deadlineAt: Date.now() + residentMs + 20_000 },
      async value => { replied = value; },
    );
    await vi.advanceTimersByTimeAsync(residentMs + 5_000);
    expect(replied).toBeUndefined();
    expect(residentCatalog).not.toHaveBeenCalled();
    startGate.resolve();
    await pending;
    expect(residentCatalog).toHaveBeenCalledTimes(1);
    expect(inspect).not.toHaveBeenCalled();
    expect(replied).toMatchObject({ agent_id: 'a1' });

    // 2) Abort/timeout while waiting for partition startup never fires an orphaned residentCatalog RPC once startup finishes.
    const slowStart = Promise.withResolvers<void>();
    const residentCatalog2 = vi.fn();
    const requests2 = new CapabilityRequests({
      configuration,
      inspector,
      waitForResidentPartition: () => slowStart.promise,
      residentCatalog: residentCatalog2,
      packageManager: undefined as never,
    });
    let timeoutReply: unknown;
    const pending2 = requests2.catalog(
      { agent_id: 'a1' },
      { requestId: 'req-starting-abort', deadlineAt: Date.now() + 5_000 },
      async value => { timeoutReply = value; },
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await pending2;
    expect(timeoutReply).toMatchObject({ error_code: 'catalog_timeout' });
    slowStart.resolve();
    await Promise.resolve();
    expect(residentCatalog2).not.toHaveBeenCalled();
  });
});

describe('refactor-1019 WorkerModelCatalogManager SWR background auth refresh', () => {
  function baseConfig(): NodeConfigurationFile {
    return {
      node: { node_id: 'n1', node_name: 'Node 1', user_id: 'u1' },
      im_service: { url: 'http://127.0.0.1:8011', token: 'tok' },
      llm: { default_model: 'd/m', providers: [] },
      gateway: { worker_runtimes: ['dsh', 'codex'], worker_runtime: 'dsh' },
      agents: [],
    };
  }

  function executableProbe(): DesktopWorkerProbeItem[] {
    return [
      {
        runtime: 'codex',
        available: true,
        resolved_path: '/usr/local/bin/codex',
        detail: 'Codex ready',
      },
    ];
  }

  function authOutcome(status: 'authenticated' | 'unauthenticated', nowMs: number): CliAuthProbeOutcome {
    return {
      auth_status: status,
      detail: status === 'authenticated' ? null : 'Not logged in',
      checked_at: new Date(nowMs).toISOString(),
    };
  }

  it('returns cached auth immediately on stale snapshot, deduplicates single-flight refresh, persists unauthenticated eviction, and fires onAuthChanged only on change', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-swr-'));
    temps.push(dir);
    let nowMs = 1_000_000;
    let authCalls = 0;
    let releaseAuth: ((value: CliAuthProbeOutcome) => void) | undefined;

    const probeAuth = vi.fn().mockImplementation(async () => {
      authCalls += 1;
      if (authCalls === 1) return authOutcome('authenticated', nowMs);
      return new Promise<CliAuthProbeOutcome>(resolve => { releaseAuth = resolve; });
    });
    const probeCli = vi.fn().mockResolvedValue({
      models: [{ id: 'gpt-5', display_name: 'GPT-5', is_default: true }],
      default_model: 'gpt-5',
    });
    const onAuthChanged = vi.fn();

    const manager = new WorkerModelCatalogManager(
      () => dir,
      () => baseConfig(),
      async () => executableProbe(),
      () => ({}),
      {
        now: () => new Date(nowMs),
        probeAuth,
        probeCli,
        onAuthChanged,
      },
    );

    // Initial explicit refresh populates cache as authenticated.
    await manager.refresh(undefined, ['codex'], { forceAuth: true });
    expect(authCalls).toBe(1);
    expect(onAuthChanged).not.toHaveBeenCalled();

    // Advance past 60s TTL -> snapshot() must return cached state immediately WITHOUT blocking on probe!
    nowMs += 61_000;
    const t0 = performance.now();
    const [snap1, snap2] = await Promise.all([manager.snapshot(), manager.snapshot()]);
    expect(performance.now() - t0).toBeLessThan(100);
    expect(snap1.find(r => r.runtime === 'codex')?.auth_status).toBe('authenticated');
    expect(snap2.find(r => r.runtime === 'codex')?.auth_status).toBe('authenticated');
    // Single-flight deduplication: only 1 background probe triggered across concurrent snapshots.
    expect(authCalls).toBe(2);
    expect(releaseAuth).toBeDefined();

    // Resolve background probe as unauthenticated -> cache must evict models, persist to disk, and fire onAuthChanged.
    releaseAuth!(authOutcome('unauthenticated', nowMs));
    await expect.poll(() => onAuthChanged.mock.calls.length, { timeout: 3000 }).toBe(1);

    const after = await manager.snapshot();
    const codexAfter = after.find(r => r.runtime === 'codex');
    expect(codexAfter?.auth_status).toBe('unauthenticated');
    expect(codexAfter?.models).toEqual([]);

    const persisted = await readWorkerModelsCache(dir);
    expect(persisted.runtimes.codex).toBeUndefined();

    // Next stale check with NO status change must NOT fire onAuthChanged again.
    nowMs += 61_000;
    probeAuth.mockResolvedValueOnce(authOutcome('unauthenticated', nowMs));
    await manager.snapshot();
    await expect.poll(() => probeAuth.mock.calls.length, { timeout: 3000 }).toBe(3);
    await new Promise(r => setTimeout(r, 30));
    expect(onAuthChanged).toHaveBeenCalledTimes(1);
  });

  it('discards stale in-flight background SWR result when superseded by force refresh or removeRuntime', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-swr-gen-'));
    temps.push(dir);
    let nowMs = 1_000_000;
    let releaseStaleBg: ((value: CliAuthProbeOutcome) => void) | undefined;
    let callIdx = 0;

    const probeAuth = vi.fn().mockImplementation(async () => {
      callIdx += 1;
      if (callIdx === 1) return authOutcome('authenticated', nowMs);
      if (callIdx === 2) return new Promise<CliAuthProbeOutcome>(resolve => { releaseStaleBg = resolve; });
      return authOutcome('authenticated', nowMs);
    });
    const probeCli = vi.fn().mockResolvedValue({
      models: [{ id: 'gpt-5', display_name: 'GPT-5', is_default: true }],
      default_model: 'gpt-5',
    });
    const onAuthChanged = vi.fn();

    const manager = new WorkerModelCatalogManager(
      () => dir,
      () => baseConfig(),
      async () => executableProbe(),
      () => ({}),
      {
        now: () => new Date(nowMs),
        probeAuth,
        probeCli,
        onAuthChanged,
      },
    );

    await manager.refresh(undefined, ['codex'], { forceAuth: true });

    // Trigger stale background refresh (callIdx = 2, parked).
    nowMs += 61_000;
    await manager.snapshot();
    expect(releaseStaleBg).toBeDefined();

    // User triggers explicit force refresh (callIdx = 3, authenticated) while stale bg is in flight.
    await manager.refresh(undefined, ['codex'], { forceAuth: true });

    // Now stale background probe returns unauthenticated -> must be ignored by authGeneration guard!
    releaseStaleBg!(authOutcome('unauthenticated', nowMs));
    await new Promise(r => setTimeout(r, 50));

    const snap = await manager.snapshot();
    expect(snap.find(r => r.runtime === 'codex')?.auth_status).toBe('authenticated');
    expect(snap.find(r => r.runtime === 'codex')?.models.length).toBe(1);
    expect(onAuthChanged).not.toHaveBeenCalled();

    // Also test removeRuntime superseding a stale background refresh.
    nowMs += 61_000;
    let releaseSecondBg: ((value: CliAuthProbeOutcome) => void) | undefined;
    probeAuth.mockImplementationOnce(() => new Promise<CliAuthProbeOutcome>(resolve => { releaseSecondBg = resolve; }));
    await manager.snapshot();
    expect(releaseSecondBg).toBeDefined();

    await manager.removeRuntime('codex');
    releaseSecondBg!(authOutcome('authenticated', nowMs));
    await new Promise(r => setTimeout(r, 50));
    const persisted = await readWorkerModelsCache(dir);
    expect(persisted.runtimes.codex).toBeUndefined();
  });
});
