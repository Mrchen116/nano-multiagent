import { describe, expect, it } from 'vitest';
import type {
  RegisteredDshModelDescriptor,
  WorkerRuntimeCatalogItem,
} from '@nano/product-contracts';
import {
  effectiveAllowedRuntimes,
  formatWorkerRuntimesContext,
  listWorkerRuntimesCatalog,
  resolveWorkerDispatch,
  SHORT_LIST_MODELS_PER_RUNTIME,
  type WorkerPolicyConfigView,
} from '../src/local-workers/policy.js';

const dshModels: RegisteredDshModelDescriptor[] = [
  { name: 'deepseek:deepseek-chat', provider: 'deepseek', model: 'deepseek-chat', display_name: 'DeepSeek Chat' },
  {
    name: 'deepseek:deepseek-reasoner',
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    display_name: 'DeepSeek Reasoner',
    reasoningEffort: 'medium',
    reasoningEfforts: ['low', 'medium', 'high'],
  },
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
        { id: 'gpt-5.4', is_default: true, reasoning_efforts: ['low', 'medium', 'high', 'xhigh'], default_reasoning_effort: 'low' },
        { id: 'gpt-5.4-mini', reasoning_efforts: ['low', 'medium'] },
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
      dshRoute: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'medium' },
      resolvedModel: 'deepseek:deepseek-reasoner',
    });

    // reasoning_effort validation & passthrough across DSH and external CLIs
    expect(resolveWorkerDispatch(cfg, catalog, dshModels, { runtime: 'dsh', model: 'deepseek:deepseek-reasoner', reasoningEffort: 'high' })).toEqual({
      ok: true,
      runtime: 'dsh',
      dshRoute: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
      resolvedModel: 'deepseek:deepseek-reasoner',
      resolvedReasoningEffort: 'high',
    });
    expect(resolveWorkerDispatch(cfg, catalog, dshModels, { runtime: 'dsh', model: 'deepseek:deepseek-reasoner', reasoningEffort: 'ultra' })).toMatchObject({
      ok: false,
      code: 'worker_reasoning_effort_not_allowed',
    });
    expect(resolveWorkerDispatch(cfg, catalog, dshModels, { runtime: 'codex', reasoningEffort: 'xhigh' })).toMatchObject({
      ok: true,
      runtime: 'codex',
      cliReasoningEffort: 'xhigh',
      resolvedReasoningEffort: 'xhigh',
    });
    expect(resolveWorkerDispatch(cfg, catalog, dshModels, { runtime: 'codex', model: 'gpt-5.4-mini', reasoningEffort: 'xhigh' })).toMatchObject({
      ok: false,
      code: 'worker_reasoning_effort_not_allowed',
    });

    // Runtime-level default reasoning_effort applies to default model only, NOT when switching to another model
    const effortOverrideCfg = baseConfig({
      workerPolicy: {
        allowed_runtimes: ['dsh', 'codex'],
        default_runtime: 'codex',
        runtime_models: { codex: { reasoning_effort: 'xhigh' } },
      },
    });
    expect(resolveWorkerDispatch(effortOverrideCfg, catalog, dshModels, { runtime: 'codex' })).toMatchObject({
      ok: true,
      runtime: 'codex',
      cliReasoningEffort: 'xhigh',
    });
    const switchedModelRes = resolveWorkerDispatch(effortOverrideCfg, catalog, dshModels, { runtime: 'codex', model: 'gpt-5.4-mini' });
    expect(switchedModelRes).toEqual({ ok: true, runtime: 'codex', cliModel: 'gpt-5.4-mini', resolvedModel: 'gpt-5.4-mini' });
  });

  it('formats ultra-lean dynamic context without flat model lists or counts, and serves curated/searchable list_runtimes on demand', () => {
    const manyModels = Array.from({ length: 18 }, (_, i) => ({
      id: `model-${i + 1}`,
      is_default: i === 15,
      ...(i === 15 ? { reasoning_efforts: ['low', 'high'], default_reasoning_effort: 'low' } : {}),
    }));
    const catalog = sampleCatalog({
      codex: { default_model: 'model-16', models: manyModels },
      antigravity: { available: false, models: [{ id: 'should-not-appear' }] },
    });
    const cfgWithOverrides = baseConfig({
      workerPolicy: {
        allowed_runtimes: ['dsh', 'codex', 'antigravity'],
        default_runtime: 'dsh',
        runtime_models: { codex: { reasoning_effort: 'high' } },
      },
    });
    const rendered = formatWorkerRuntimesContext(cfgWithOverrides, catalog, dshModels);
    expect(rendered).toBeTruthy();
    expect(rendered).toContain('omit runtime, model & reasoning_effort by default');
    expect(rendered).toContain('dsh [default]: ready | default=deepseek:deepseek-chat');
    expect(rendered).toContain('codex: ready | default=model-16 | effort=high (override)');
    expect(rendered).toContain('delegate_worker(action="list_runtimes")');
    expect(rendered).not.toContain('models=[');
    expect(rendered).not.toContain('18 models');
    expect(rendered).toContain('antigravity: unavailable');
    expect(rendered).not.toContain('should-not-appear');

    // list_runtimes returns curated short list of 6 (default first) + omitted_models, and search returns all matches
    const listed = listWorkerRuntimesCatalog(cfgWithOverrides, catalog, dshModels, { runtime: 'codex' });
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.runtimes).toHaveLength(1);
      expect(listed.runtimes[0]!.models).toHaveLength(SHORT_LIST_MODELS_PER_RUNTIME);
      expect(listed.runtimes[0]!.models[0]).toMatchObject({ id: 'model-16', is_default: true, reasoning_efforts: ['low', 'high'] });
      expect(listed.runtimes[0]!.omitted_models).toBe(18 - SHORT_LIST_MODELS_PER_RUNTIME);
      expect(listed.hint).toContain('search=');
    }
    const searched = listWorkerRuntimesCatalog(cfgWithOverrides, catalog, dshModels, { runtime: 'codex', search: 'model-18' });
    expect(searched.ok).toBe(true);
    if (searched.ok) {
      expect(searched.runtimes[0]!.models.map(m => m.id)).toEqual(['model-18']);
      expect(searched.runtimes[0]!.omitted_models).toBeUndefined();
    }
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

    // Rejection available_workers prioritizes default_model first even when truncated to SHORT_LIST_MODELS_PER_RUNTIME
    const rej = resolveWorkerDispatch(cfg, catalog, dshModels, { runtime: 'claude' });
    expect(rej.ok).toBe(false);
    if (!rej.ok) {
      const dshSummary = rej.available_workers.find(w => w.runtime === 'dsh');
      expect(dshSummary?.default_model).toBe('deepseek:deepseek-reasoner');
      const codexSummary = rej.available_workers.find(w => w.runtime === 'codex');
      expect(codexSummary?.models[0]).toBe('m-14');
      expect(codexSummary?.models).toHaveLength(SHORT_LIST_MODELS_PER_RUNTIME);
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
    expect(disabledRendered).not.toContain('omit runtime, model & reasoning_effort by default');
  });
});
