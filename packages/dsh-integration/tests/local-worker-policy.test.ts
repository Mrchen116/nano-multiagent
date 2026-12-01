import { describe, expect, it } from 'vitest';
import type {
  RegisteredDshModelDescriptor,
  WorkerRuntimeCatalogItem,
} from '@nano/product-contracts';
import {
  effectiveAllowedRuntimes,
  formatWorkerRuntimesContext,
  MAX_CONTEXT_MODELS_PER_RUNTIME,
  resolveWorkerDispatch,
  type WorkerPolicyConfigView,
} from '../src/local-workers/policy.js';

const dshModels: RegisteredDshModelDescriptor[] = [
  { name: 'deepseek:deepseek-chat', provider: 'deepseek', model: 'deepseek-chat', display_name: 'DeepSeek Chat' },
  { name: 'deepseek:deepseek-reasoner', provider: 'deepseek', model: 'deepseek-reasoner', display_name: 'DeepSeek Reasoner' },
];

function sampleCatalog(overrides: Partial<Record<WorkerRuntimeCatalogItem['runtime'], Partial<WorkerRuntimeCatalogItem>>> = {}): WorkerRuntimeCatalogItem[] {
  const base: WorkerRuntimeCatalogItem[] = [
    {
      runtime: 'dsh',
      enabled: true,
      available: true,
      resolved_path: null,
      detail: '内置受管 DSH 运行时已就绪',
      model_probe_status: 'ready',
      default_model: 'deepseek:deepseek-chat',
      models: [
        { id: 'deepseek:deepseek-chat', is_default: true },
        { id: 'deepseek:deepseek-reasoner' },
      ],
      checked_at: '2026-12-01T00:00:00.000Z',
    },
    {
      runtime: 'codex',
      enabled: true,
      available: true,
      resolved_path: '/usr/local/bin/codex',
      detail: 'Found',
      model_probe_status: 'ready',
      default_model: 'gpt-5.4',
      models: [
        { id: 'gpt-5.4', is_default: true },
        { id: 'gpt-5.4-mini' },
        { id: 'o4-mini' },
      ],
      checked_at: '2026-12-01T00:00:00.000Z',
    },
    {
      runtime: 'claude',
      enabled: false,
      available: true,
      resolved_path: '/usr/local/bin/claude',
      detail: 'Found',
      model_probe_status: 'ready',
      default_model: 'claude-sonnet-4-6',
      models: [{ id: 'claude-sonnet-4-6', is_default: true }],
      checked_at: '2026-12-01T00:00:00.000Z',
    },
    {
      runtime: 'antigravity',
      enabled: true,
      available: false,
      resolved_path: null,
      detail: 'CLI not found',
      model_probe_status: 'unavailable',
      default_model: null,
      models: [],
      checked_at: '2026-12-01T00:00:00.000Z',
    },
  ];
  return base.map(item => ({ ...item, ...(overrides[item.runtime] ?? {}) }));
}

function baseConfig(partial: Partial<WorkerPolicyConfigView> = {}): WorkerPolicyConfigView {
  return {
    mode: 'global',
    provider: 'deepseek',
    model: 'deepseek-chat',
    workerRuntime: 'dsh',
    workerRuntimes: ['dsh', 'codex', 'antigravity'],
    workerPolicy: null,
    ...partial,
  };
}

describe('local-workers policy resolution & context formatting', () => {
  it('dynamically inherits all node-enabled runtimes when workerPolicy is null', () => {
    const catalog = sampleCatalog({ claude: { enabled: true } });
    expect(effectiveAllowedRuntimes(baseConfig(), catalog)).toEqual(['dsh', 'codex', 'claude', 'antigravity']);
  });

  it('intersects customized workerPolicy with node-enabled runtimes', () => {
    const catalog = sampleCatalog({ codex: { enabled: false } });
    const cfg = baseConfig({
      workerPolicy: {
        allowed_runtimes: ['dsh', 'codex'],
        default_runtime: 'dsh',
      },
    });
    expect(effectiveAllowedRuntimes(cfg, catalog)).toEqual(['dsh']);
  });

  it('omits cliModel when runtime & model are omitted on an external CLI without whitelist', () => {
    const catalog = sampleCatalog();
    const cfg = baseConfig({
      workerPolicy: {
        allowed_runtimes: ['dsh', 'codex'],
        default_runtime: 'codex',
      },
    });
    const decision = resolveWorkerDispatch(cfg, catalog, dshModels, {});
    expect(decision).toEqual({
      ok: true,
      runtime: 'codex',
      resolvedModel: 'gpt-5.4',
    });
    if (decision.ok) expect(decision.cliModel).toBeUndefined();
  });

  it('enforces explicit model validation across ready, cached, unavailable, unprobed, and whitelist states', () => {
    const cfg = baseConfig();

    // ready: rejects unknown model with structured available_workers
    const readyReject = resolveWorkerDispatch(cfg, sampleCatalog(), dshModels, { runtime: 'codex', model: 'not-real' });
    expect(readyReject.ok).toBe(false);
    if (!readyReject.ok) {
      expect(readyReject.code).toBe('worker_model_not_allowed');
      expect(readyReject.available_workers.find(w => w.runtime === 'codex')?.models).toContain('gpt-5.4');
    }

    // cached: accepts cached model, rejects unknown model
    const cachedCat = sampleCatalog({ codex: { model_probe_status: 'cached' } });
    expect(resolveWorkerDispatch(cfg, cachedCat, dshModels, { runtime: 'codex', model: 'o4-mini' })).toMatchObject({
      ok: true,
      runtime: 'codex',
      cliModel: 'o4-mini',
    });
    expect(resolveWorkerDispatch(cfg, cachedCat, dshModels, { runtime: 'codex', model: 'unknown' })).toMatchObject({
      ok: false,
      code: 'worker_model_not_allowed',
    });

    // unavailable / unprobed with no whitelist: passes through to CLI
    const unprobedCat = sampleCatalog({ codex: { model_probe_status: 'unprobed', models: [], default_model: null } });
    expect(resolveWorkerDispatch(cfg, unprobedCat, dshModels, { runtime: 'codex', model: 'custom-model' })).toMatchObject({
      ok: true,
      runtime: 'codex',
      cliModel: 'custom-model',
    });

    // whitelist active without overrideDefault: rejects when CLI default is outside whitelist
    const whitelistCfg = baseConfig({
      workerPolicy: {
        allowed_runtimes: ['codex'],
        default_runtime: 'codex',
        runtime_models: { codex: { allowed_models: ['o4-mini'] } },
      },
    });
    expect(resolveWorkerDispatch(whitelistCfg, sampleCatalog(), dshModels, {})).toMatchObject({
      ok: false,
      code: 'worker_model_not_allowed',
    });

    // whitelist active without overrideDefault: passes validated CLI default explicitly when it IS in whitelist
    const whitelistWithDefault = baseConfig({
      workerPolicy: {
        allowed_runtimes: ['codex'],
        default_runtime: 'codex',
        runtime_models: { codex: { allowed_models: ['gpt-5.4', 'o4-mini'] } },
      },
    });
    expect(resolveWorkerDispatch(whitelistWithDefault, sampleCatalog(), dshModels, {})).toEqual({
      ok: true,
      runtime: 'codex',
      cliModel: 'gpt-5.4',
      resolvedModel: 'gpt-5.4',
    });
  });

  it('rejects node-disabled, unauthorized, unavailable, and dsh computer_use requests without silent fallback', () => {
    const cfg = baseConfig();
    const catalog = sampleCatalog();

    // claude is disabled on node
    expect(resolveWorkerDispatch(cfg, catalog, dshModels, { runtime: 'claude' })).toMatchObject({
      ok: false,
      code: 'worker_runtime_not_allowed',
    });

    // antigravity is enabled on node but unavailable
    expect(resolveWorkerDispatch(cfg, catalog, dshModels, { runtime: 'antigravity' })).toMatchObject({
      ok: false,
      code: 'worker_runtime_unavailable',
    });

    // computer_use on dsh rejected explicitly
    expect(resolveWorkerDispatch(cfg, catalog, dshModels, { runtime: 'dsh', computerRequestRef: 'msg-1' })).toMatchObject({
      ok: false,
      code: 'computer_use_requires_cli_worker',
    });

    // dsh explicit registered model resolves to pinned dshRoute
    expect(resolveWorkerDispatch(cfg, catalog, dshModels, { runtime: 'dsh', model: 'deepseek:deepseek-reasoner' })).toEqual({
      ok: true,
      runtime: 'dsh',
      dshRoute: { provider: 'deepseek', model: 'deepseek-reasoner' },
      resolvedModel: 'deepseek:deepseek-reasoner',
    });
  });

  it('formats dynamic context with 12-model truncation prioritizing default and omits models for unavailable runtimes', () => {
    const manyModels = Array.from({ length: 18 }, (_, i) => ({
      id: `model-${i + 1}`,
      is_default: i === 15,
    }));
    const catalog = sampleCatalog({
      codex: {
        default_model: 'model-16',
        models: manyModels,
      },
      antigravity: {
        available: false,
        models: [{ id: 'should-not-appear' }],
      },
    });
    const rendered = formatWorkerRuntimesContext(baseConfig(), catalog, dshModels);
    expect(rendered).toBeTruthy();
    expect(rendered).toContain('omit runtime & model by default');
    expect(rendered).toContain('dsh [default]');
    // Default model-16 is prioritized first and list is capped at 12 + (+6 more)
    expect(rendered).toContain('models=[model-16, model-1,');
    expect(rendered).toContain(`(+${18 - MAX_CONTEXT_MODELS_PER_RUNTIME} more)`);
    // Unavailable runtime omits model list
    expect(rendered).toContain('antigravity: unavailable');
    expect(rendered).not.toContain('should-not-appear');
  });

  it('uses the Agent own base model for DSH default, warns when default_runtime is disabled, and orders rejection models default-first', () => {
    const manyModels = Array.from({ length: 15 }, (_, i) => ({
      id: `m-${i + 1}`,
      is_default: i === 13,
    }));
    const catalog = sampleCatalog({
      codex: {
        default_model: 'm-14',
        models: manyModels,
      },
    });
    // Agent base model (deepseek:deepseek-reasoner) differs from node default (deepseek:deepseek-chat)
    const cfg = baseConfig({
      provider: 'deepseek',
      model: 'deepseek-reasoner',
    });
    const rendered = formatWorkerRuntimesContext(cfg, catalog, dshModels);
    expect(rendered).toContain('dsh [default]: ready | default=deepseek:deepseek-reasoner');
    const defaultDispatch = resolveWorkerDispatch(cfg, catalog, dshModels, {});
    expect(defaultDispatch).toEqual({ ok: true, runtime: 'dsh', resolvedModel: 'deepseek:deepseek-reasoner' });

    // Rejection available_workers prioritizes default_model first even when truncated to 12
    const rej = resolveWorkerDispatch(cfg, catalog, dshModels, { runtime: 'claude' });
    expect(rej.ok).toBe(false);
    if (!rej.ok) {
      const dshSummary = rej.available_workers.find(w => w.runtime === 'dsh');
      expect(dshSummary?.default_model).toBe('deepseek:deepseek-reasoner');
      const codexSummary = rej.available_workers.find(w => w.runtime === 'codex');
      expect(codexSummary?.models[0]).toBe('m-14');
      expect(codexSummary?.models).toHaveLength(MAX_CONTEXT_MODELS_PER_RUNTIME);
    }

    // Configured default_runtime disabled on node emits explicit warning header
    const disabledDefaultCfg = baseConfig({
      workerPolicy: {
        allowed_runtimes: ['dsh', 'claude'],
        default_runtime: 'claude',
      },
    });
    const disabledRendered = formatWorkerRuntimesContext(disabledDefaultCfg, catalog, dshModels);
    expect(disabledRendered).toContain('configured default "claude" is currently disabled on this node');
    expect(disabledRendered).not.toContain('omit runtime & model by default');
  });
});
