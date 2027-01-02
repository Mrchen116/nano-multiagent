import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { BUILTIN_MODEL_CATALOG_VERSION } from '@nano/product-contracts/builtin-model-catalog';
import { selectMainRuntime } from '@nano/product-contracts/worker-runtimes';
import { NodeConfiguration } from '../src/configuration.js';
import { projectCapabilities } from '../src/capabilities.js';
import { ModelSetup } from '../src/model-setup.js';
import { ModelSetupError } from '../src/model-types.js';
import { providerProfiles } from '../src/providers.js';
import { registeredDshModelDescriptors } from '../src/worker-models.js';

async function fixture(run: (f: Awaited<ReturnType<typeof create>>) => Promise<void>) {
  const f = await create(); try {await run(f);} finally {await f.setup.stop(); await rm(f.home, {recursive: true, force: true});}
}
async function create() {
  const home = await mkdtemp(join(tmpdir(), 'nano-model-management-'));
  const path = join(home, 'config.yaml');
  await writeFile(path, JSON.stringify({node: {node_id: 'n', user_id: 'u', workspace_base: home}, im_service: {url: 'https://im.test', token: 'preserve'}, agents: [], llm: {default_model: '', providers: []}}));
  const config = await NodeConfiguration.read(path);
  let record: any = null;
  const runtime = {request: vi.fn(async (method: string, value: any): Promise<any> => {
    if (method === 'model.setup.catalog') return [{provider: 'openai', models: [{id: 'test'}]}];
    if (method === 'model.setup.credential') return {record};
    if (method === 'model.setup.stage') record = value.api_key ? {kind: 'api-key', key: value.api_key} : null;
    if (method === 'model.setup.restore') record = value.record;
    return {};
  }), onNotification: vi.fn((_listener: import('@nano/product-contracts/runtime-rpc').NotificationListener) => () => {})};
  const probe = vi.fn(async (_value: any, _signal: AbortSignal) => {});
  const setup = new ModelSetup(config, runtime, probe);
  const save = (extra = {}) => setup.handle({action: 'save', revision: config.modelRevision, source: 'custom', display_name: 'My API', protocol: 'openai-completions', base_url: 'http://localhost:1234/v1', api_key: 'initial-secret', models: [{id: 'shared-model'}], ...extra});
  const done = async (state = 'succeeded') => {await expect.poll(async () => (await setup.handle({action: 'status'})).operation?.state).toBe(state);};
  return {home, path, config, runtime, probe, setup, save, done};
}

it('probes away from live routes, supports duplicate wire IDs, edits blank-key credentials and persists stable references', async () => fixture(async f => {
  let release!: () => void;
  f.probe.mockImplementationOnce(async () => new Promise<void>(resolve => {release = resolve;}));
  const started = await f.save();
  expect(started.operation?.state).toBe('testing');
  expect(JSON.stringify(started)).not.toContain('initial-secret');
  await expect.poll(() => typeof release).toBe('function');
  expect(f.runtime.request.mock.calls.some(([method]) => method === 'model.setup.stage')).toBe(false);
  release(); await f.done();
  const provider = f.config.value.llm.providers[0]!;
  const reference = provider.models[0]!.name;
  await f.save({provider: provider.name, api_key: '', base_url: 'http://localhost:1234/updated/v1', models: [{id: 'shared-model', display_name: 'Renamed'}, {id: 'second'}]}); await f.done();
  expect(f.probe.mock.calls.at(-1)?.[0].api_key).toBe('initial-secret');
  expect(f.config.value.llm.providers[0]?.models[0]?.name).toBe(reference);
  await f.save({provider:provider.name, api_key:'', base_url:'http://localhost:2345/v1'});
  await f.done('failed');
  expect(f.probe).toHaveBeenCalledTimes(2);
  await f.save(); await f.done();
  expect(f.config.value.llm.providers).toHaveLength(2);
  expect(f.config.value.llm.providers[1]?.models[0]?.name).not.toBe(reference);
  const saved = await readFile(f.path, 'utf8');
  expect(saved).not.toContain('initial-secret');
  expect((await NodeConfiguration.read(f.path)).value.im_service.token).toBe('preserve');
}));

it('tests only changed IDs or capabilities and persists the entire service without retesting labels', async () => fixture(async f => {
  const models = Array.from({length: 12}, (_, i) => ({id: i === 1 ? 'kimi-k2' : i === 9 ? 'gpt-6-astra' : `model-${i + 1}`}));
  await f.save({models}); await f.done();
  expect(f.probe.mock.calls[0]?.[0].models).toEqual(models.map(m => m.id));
  const edit = {provider: f.config.value.llm.providers[0]!.name, api_key: '', models};
  f.probe.mockClear();
  await f.save({...edit, display_name: 'New label', models: models.map(m => ({...m, display_name: 'Label ' + m.id}))});
  await f.done();
  expect(f.probe).not.toHaveBeenCalled();
  expect((await NodeConfiguration.read(f.path)).value.llm.providers[0]).toMatchObject({display_name: 'New label'});

  models[9] = {id: 'gpt-6.3-astra'};
  await f.save(edit); await f.done();
  expect(f.probe.mock.calls[0]?.[0].models).toEqual(['gpt-6.3-astra']);
  expect((await NodeConfiguration.read(f.path)).value.llm.providers[0]?.models.map(m => m.id)).toEqual(models.map(m => m.id));
  const updated = [...models.slice(0, -1), {id: 'new-model'}];
  await f.save({...edit, models: updated}); await f.done();
  expect(f.probe.mock.calls[1]?.[0].models).toEqual(['new-model']);
  await f.save({...edit, models: updated.map((m, i) => i === 3 ? {...m, reasoning_efforts: {high: 'high'}} : m)}); await f.done();
  expect(f.probe.mock.calls[2]?.[0].models).toEqual(['model-4']);
  await f.save({...edit, models: updated.slice(0, -1).reverse()}); await f.done();
  expect(f.probe).toHaveBeenCalledTimes(3);
}));

it.each([{base_url: 'http://localhost:1234/new/v1'}, {base_url: 'http://localhost:2345/v1', api_key: 'new-origin-key'}, {protocol: 'openai-responses'}, {api_key: 'rotated'}])(
  'checks every remaining model for a connection change %j', async change => fixture(async f => {
    const models = [{id: 'one'}, {id: 'two'}];
    await f.save({models}); await f.done();
    f.probe.mockClear();
    await f.save({provider: f.config.value.llm.providers[0]!.name, api_key: '', models, ...change}); await f.done();
    expect(f.probe.mock.calls[0]?.[0].models).toEqual(['one', 'two']);
  }),
);

it('keeps the reasoning catalog of untested native models', async () => fixture(async f => {
  const reasoning = {default: 'medium', levels: ['medium', 'high']};
  const options = {source: 'openai', base_url: undefined, protocol: undefined, models: [{id: 'test'}]};
  f.probe.mockResolvedValueOnce({resolved_models: [{id: 'test', reasoning}]} as any);
  await f.save(options); await f.done();
  f.probe.mockResolvedValueOnce({resolved_models: [{id: 'next', reasoning}]} as any);
  await f.save({...options, provider: 'openai', api_key: '', models: [...options.models, {id: 'next'}]}); await f.done();
  expect(f.probe.mock.calls[1]?.[0].models).toEqual(['next']);
  const saved = f.config.value.llm.providers[0]!.models;
  expect(saved.map(m => m.reasoning)).toEqual([undefined, undefined]);
  expect(saved.map(m => m.observed_reasoning)).toEqual([reasoning,reasoning].map(r=>({...r,version:BUILTIN_MODEL_CATALOG_VERSION})));
  expect(registeredDshModelDescriptors((await NodeConfiguration.read(f.path)).value).map(m=>m.reasoningEfforts))
    .toEqual([reasoning.levels,reasoning.levels]);
}));

it('preserves existing routes on failed probes, cancellation, busy operations and stale drafts', async () => fixture(async f => {
  await f.save(); await f.done();
  const original = JSON.stringify(f.config.value.llm);
  f.probe.mockRejectedValueOnce(new Error('secret upstream response'));
  await f.save({provider: f.config.value.llm.providers[0]!.name, api_key: 'bad'}); await f.done('failed');
  expect(JSON.stringify(await f.setup.handle({action: 'status'}))).not.toContain('secret upstream');
  expect(JSON.stringify(f.config.value.llm)).toBe(original);
  f.probe.mockImplementationOnce(async (_v, signal) => new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), {once: true})));
  await f.save(); await expect.poll(() => f.probe.mock.calls.length).toBe(3);
  expect((await f.save()).error?.code).toBe('busy');
  await f.setup.handle({action: 'cancel'}); await f.done('cancelled');
  expect(JSON.stringify(f.config.value.llm)).toBe(original);
  expect((await f.save({revision: 'outdated'})).error?.code).toBe('conflict');
}));

it('protects a saved concrete model until its assistant moves, then retires the old ID', async () => fixture(async f => {
  await f.save({models: [{id: 'other'}, {id: 'gpt-6-astra'}]}); await f.done();
  const status = await f.setup.handle({action: 'status'});
  const references = status.models.map(m => m.model);
  const selected = selectMainRuntime(references, status.default_model, [], 'dsh', references[1]);
  expect(selected?.default_model).toBe(references[1]);
  f.config.value.agents.push({agent_id: 'pinned', title: 'Research', default_model: selected!.default_model!,
    workspace_root: f.home, skills_selection_mode: 'explicit_denylist'});
  const edit = {provider: status.services[0]!.provider, api_key: '', models: [{id: 'other'}, {id: 'gpt-6.3-astra'}]};
  f.probe.mockClear();
  expect((await f.save(edit)).error).toMatchObject({code: 'in_use', dependencies: [{agent_id: 'pinned', display_name: 'Research'}]});
  expect(f.probe).not.toHaveBeenCalled();
  expect(f.config.modelRevision).toBe(status.revision);
  f.config.value.agents[0]!.default_model = references[0]!;
  await f.save(edit); await f.done();
  expect(f.probe.mock.calls[0]?.[0].models).toEqual(['gpt-6.3-astra']);
  const updated = await f.setup.handle({action: 'status'});
  expect(updated.models.map(m => m.model)).toEqual([references[0], edit.provider + '/gpt-6.3-astra']);
  expect(selectMainRuntime(updated.models.map(m => m.model), updated.default_model, [], 'dsh', references[1])).toBeNull();
  expect((await NodeConfiguration.read(f.path)).value.agents[0]?.default_model).toBe(references[0]);
}));

it('blocks used model removal and rolls back live credentials if YAML publication fails', async () => fixture(async f => {
  await f.save(); await f.done();
  const provider = f.config.value.llm.providers[0]!;
  f.config.value.agents.push({agent_id: 'agent', title: 'Helper', default_model: provider.models[0]!.name, workspace_root: f.home, skills_selection_mode: 'explicit_denylist'});
  const removal = await f.setup.handle({action: 'remove', provider: provider.name, revision: f.config.modelRevision});
  expect(removal.error).toMatchObject({code: 'in_use', dependencies: [{agent_id: 'agent', display_name: 'Helper'}]});
  f.config.value.agents = [];
  const write = vi.spyOn(f.config as any, 'writeFile').mockRejectedValueOnce(new Error('disk failed'));
  await f.save({provider: provider.name, api_key: 'rotated'}); await f.done('failed');
  expect(f.runtime.request.mock.calls.findLast(([method]) => method === 'model.setup.restore')?.[1].record.key).toBe('initial-secret');
  write.mockRestore();
  await f.setup.handle({action: 'remove', provider: provider.name, revision: f.config.modelRevision}); await f.done();
  expect(f.config.value.llm.providers).toEqual([]);
}));

it('restores a staged key after the child exits before config publication', async () => fixture(async f => {
  await f.save(); await f.done();
  const provider = f.config.value.llm.providers[0]!;
  const original = f.runtime.request.getMockImplementation()!;
  let unavailable = true;
  f.runtime.request.mockImplementation(async (method, value) => {
    if (method === 'model.setup.stage' && unavailable) {await original(method, value); throw new Error('child exited');}
    if (method === 'model.setup.restore' && unavailable) throw new Error('unavailable');
    return original(method, value);
  });
  await f.save({provider: provider.name, api_key: 'rotated'});
  await expect.poll(() => f.runtime.request.mock.calls.some(([method]) => method === 'model.setup.restore')).toBe(true);
  expect((await f.save()).error?.code).toBe('busy');
  unavailable = false; await f.setup.recover(); await f.done('failed');
  await f.save({provider: provider.name, api_key: '', models: [{id: 'shared-model'}, {id: 'retry'}]}); await f.done();
  expect(f.probe.mock.calls.at(-1)?.[0].api_key).toBe('initial-secret');
}));


it('opens legacy protocol defaults correctly and migrates an inline key without changing old model references', async () => fixture(async f => {
  f.config.value.llm = {default_model: 'legacy-model', providers: [{name: 'anthropic', base_url: 'http://localhost:1234', api_key: 'legacy-key', models: [{name: 'legacy-model', reasoning: {default: 'high', levels: ['high']}}]}]};
  const status = await f.setup.handle({action: 'status'});
  expect(status.services[0]).toMatchObject({protocol: 'anthropic-messages', credential_stored: true, models: [{name: 'legacy-model', id: 'legacy-model'}]});
  await f.save({provider: 'anthropic', api_key: '', protocol: 'anthropic-messages', models: [{id: 'legacy-model'}]}); await f.done();
  expect(f.probe.mock.calls[0]?.[0].api_key).toBe('legacy-key');
  expect(f.probe.mock.calls[0]?.[0].reasoning_efforts).toEqual({'legacy-model':'high'});
  expect(f.config.value.llm.providers[0]).not.toHaveProperty('api_key');
  expect(f.config.value.llm.providers[0]?.models[0]).toMatchObject({name: 'legacy-model', id: 'legacy-model', reasoning: {default: 'high', levels: ['high']}});
  expect(f.runtime.request.mock.calls.find(([method]) => method === 'model.setup.stage')?.[1].providers.anthropic).not.toHaveProperty('apiKeyEnv');
}));

it('persists custom reasoning_efforts, toggles off via null while preserving fixed reasoning, enforces Anthropic forceAdaptiveThinking isolation, and validates runtime effort', async () => fixture(async f => {
  await f.save({
    protocol: 'anthropic-messages',
    base_url: 'http://localhost:1234',
    models: [{ id: 'claude-custom', reasoning_efforts: { off: null, low: 'low', high: 'max' } }],
  });
  await f.done();

  const provider = f.config.value.llm.providers[0]!;
  expect(provider.models[0]?.reasoning_efforts).toEqual({ off: null, low: 'low', high: 'max' });

  // Custom anthropic-messages emits forceAdaptiveThinking: true; non-anthropic never does.
  const profiles = providerProfiles(f.config.value.llm).providers as Record<string, any>;
  expect(profiles[provider.name]?.models?.[0]).toMatchObject({
    id: 'claude-custom',
    reasoningEfforts: { off: null, low: 'low', high: 'max' },
    compat: { forceAdaptiveThinking: true },
  });

  // Worker descriptors and runtime validation consume reasoning_efforts uniformly.
  expect(registeredDshModelDescriptors(f.config.value)[0]).toMatchObject({
    reasoningEfforts: ['off', 'low', 'high'],
  });
  expect(() => f.config.runtime({
    agent_id: 'a1',
    title: 'A1',
    default_model: provider.models[0]!.name,
    reasoning_effort: 'xhigh',
    workspace_root: f.home,
    skills_selection_mode: 'explicit_denylist',
  })).toThrow(/Unsupported reasoning effort/);
  expect(f.config.runtime({
    agent_id: 'a1',
    title: 'A1',
    default_model: provider.models[0]!.name,
    reasoning_effort: 'high',
    workspace_root: f.home,
    skills_selection_mode: 'explicit_denylist',
  }).reasoningEffort).toBe('high');

  expect(f.probe.mock.calls[0]?.[0].reasoning_efforts).toEqual({ 'claude-custom': 'off' });
  expect(f.config.runtime({ agent_id: 'a1', workspace_root: f.home }).reasoningEffort).toBe('off');
  expect((await f.setup.handle({action: 'status'})).services[0]?.models[0]?.reasoning).toEqual({
    kind: 'selectable', levels: ['off', 'low', 'high'], default: 'off',
  });
  provider.models[0]!.reasoning = { default: 'medium' };
  expect(() => f.config.runtime({ agent_id: 'a1', workspace_root: f.home })).toThrow(/reasoning effort/);
  delete provider.models[0]!.reasoning;
  // Turning reasoning off explicitly via null removes reasoning_efforts on save.
  await f.save({
    provider: provider.name,
    protocol: 'openai-completions',
    base_url: 'http://localhost:1234/v1',
    api_key: '',
    models: [{ id: 'claude-custom', reasoning_efforts: null }],
  });
  await f.done();
  expect(f.config.value.llm.providers[0]?.models[0]?.reasoning_efforts).toBeUndefined();
  expect((providerProfiles(f.config.value.llm).providers as Record<string, any>)[provider.name]?.models?.[0]?.compat).toBeUndefined();

  // Hand-written reasoning: 'fixed' rejects non-empty reasoning_effort and survives custom edit with reasoning_efforts: null.
  f.config.value.llm.providers[0]!.models[0]!.reasoning = 'fixed';
  expect(() => f.config.runtime({
    agent_id: 'a1',
    title: 'A1',
    default_model: provider.models[0]!.name,
    reasoning_effort: 'high',
    workspace_root: f.home,
    skills_selection_mode: 'explicit_denylist',
  })).toThrow(/fixed reasoning/);
  await f.save({
    provider: provider.name,
    protocol: 'openai-completions',
    base_url: 'http://localhost:1234/v1',
    api_key: '',
    models: [{ id: 'claude-custom', reasoning_efforts: null }],
  });
  await f.done();
  expect(f.config.value.llm.providers[0]?.models[0]?.reasoning).toBe('fixed');
}));

it('uses the verified loopback record immediately, including in a new assistant runtime', async () => fixture(async f => {
  await f.save({api_key: ''});
  await f.done();
  const provider = f.config.value.llm.providers[0]!;
  expect(provider.credential_stored).toBe(false);
  const staged = f.runtime.request.mock.calls.find(([method]) => method === 'model.setup.stage')![1];
  expect(staged.api_key).toBe('nano-local-proxy');
  expect(staged.providers[provider.name]).not.toHaveProperty('apiKeyEnv');
  const saved = (await NodeConfiguration.read(f.path)).value.llm;
  expect(providerProfiles(saved).providers[provider.name]).not.toHaveProperty('apiKeyEnv');
  delete saved.providers[0]!.credential_stored;
  expect(Object.values(providerProfiles(saved).env)).toContain('nano-local-proxy');
}));

it('allows keyless Gemini custom APIs consistently with other protocols while enforcing 4-level fixed reasoning rules', async () => fixture(async f => {
  // Gemini create without key succeeds and injects the local placeholder key, matching other custom protocols.
  await f.save({
    protocol: 'google-generative-ai',
    base_url: 'http://10.0.2.2:18082/v1beta',
    api_key: '',
    models: [{ id: 'gemini-2.5-pro' }],
  });
  await f.done();
  const keylessGemini = f.config.value.llm.providers[0]!;
  expect(keylessGemini.protocol).toBe('google-generative-ai');
  expect(keylessGemini.credential_stored).toBe(false);
  const stagedKeyless = f.runtime.request.mock.calls.findLast(([method]) => method === 'model.setup.stage')![1];
  expect(stagedKeyless.api_key).toBe('nano-local-proxy');

  // Keyless discover for Gemini also proceeds without rejecting on missing API key.
  const discovered = await f.setup.handle({
    action: 'discover',
    protocol: 'google-generative-ai',
    base_url: 'http://10.0.2.2:18082/v1beta',
  });
  expect(discovered.error).toBeUndefined();

  // Gemini still rejects off / xhigh / custom wire value.
  for (const bad of [{ off: null, low: 'low' }, { xhigh: 'xhigh' }, { low: 'custom' }] as const) {
    const res = await f.save({
      protocol: 'google-generative-ai',
      base_url: 'https://generativelanguage.googleapis.com/v1beta',
      api_key: 'gm-secret',
      models: [{ id: 'gemini-2.5-pro', reasoning_efforts: bad }],
    });
    expect(res.error?.code).toBe('invalid');
  }

  // Valid Gemini create with key and 4-level fixed reasoning succeeds without forceAdaptiveThinking.
  await f.save({
    protocol: 'google-generative-ai',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    api_key: 'gm-secret',
    models: [{ id: 'gemini-2.5-pro', reasoning_efforts: { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high' } }],
  });
  await f.done();
  const geminiProvider = f.config.value.llm.providers.find(p => p.base_url === 'https://generativelanguage.googleapis.com/v1beta')!;
  const geminiProfile = (providerProfiles({ default_model: '', providers: [geminiProvider] }).providers as Record<string, any>)[geminiProvider.name]!;
  expect(geminiProfile.api).toBe('google-generative-ai');
  expect(f.config.runtime({ agent_id: 'gemini', workspace_root: f.home, default_model: geminiProvider.models[0]!.name }).reasoningEffort).toBe('medium');
  expect(geminiProfile.apiKey).toBeUndefined();
  expect(geminiProfile.models?.[0]?.compat).toBeUndefined();
}));

it('gates discover credential reuse to same-origin URLs, persists native resolved_models without overriding DSH catalog, and preserves structured diagnostics', async () => fixture(async f => {
  await f.save({ base_url: 'https://trusted.example/v1', api_key: 'trusted-key', models: [{ id: 'm1' }] });
  await f.done();
  const provider = f.config.value.llm.providers[0]!;

  f.runtime.request.mockImplementation(async (method: string, value: any): Promise<any> => {
    if (method === 'model.setup.catalog') return [{ provider: 'openai', models: [{ id: 'o3' }] }];
    if (method === 'model.setup.credential') return { record: { kind: 'api-key', key: 'trusted-key' } };
    if (method === 'model.setup.discover') return { models: [{ id: 'discovered-a', name: 'Model A' }] };
    return {};
  });

  // Same-origin edit discover reuses stored key.
  const sameOrigin = await f.setup.handle({
    action: 'discover',
    provider: provider.name,
    protocol: 'openai-completions',
    base_url: 'https://trusted.example/v1/extra',
  });
  expect(sameOrigin.discovered_models).toEqual([{ id: 'discovered-a', name: 'Model A' }]);
  expect(f.runtime.request).toHaveBeenCalledWith('model.setup.discover', {
    base_url: 'https://trusted.example/v1/extra',
    protocol: 'openai-completions',
    api_key: 'trusted-key',
  });

  // Cross-origin edit discover with blank key MUST NOT send stored key.
  f.runtime.request.mockClear();
  await f.setup.handle({
    action: 'discover',
    provider: provider.name,
    protocol: 'openai-completions',
    base_url: 'https://evil.example/v1',
  });
  expect(f.runtime.request).toHaveBeenCalledWith('model.setup.discover', {
    base_url: 'https://evil.example/v1',
    protocol: 'openai-completions',
  });

  // Native save persists resolved_models reasoning, while providerProfiles leaves native reasoningEfforts/compat untouched for DSH inheritance.
  f.probe.mockResolvedValueOnce({ resolved_models: [{ id: 'o3', reasoning: { default: 'medium', levels: ['low', 'medium', 'high'] } }] } as any);
  await f.save({
    source: 'openai',
    display_name: 'OpenAI',
    protocol: undefined,
    base_url: undefined,
    api_key: 'oa-key',
    models: [{ id: 'o3' }],
  });
  await f.done();
  const nativeProvider = f.config.value.llm.providers.find(p => p.native)!;
  expect(nativeProvider.models[0]?.reasoning).toBeUndefined();
  expect(nativeProvider.models[0]?.observed_reasoning).toEqual({ version: BUILTIN_MODEL_CATALOG_VERSION, default: 'medium', levels: ['low', 'medium', 'high'] });
  const nativeProfileModel = (providerProfiles({ default_model: '', providers: [nativeProvider] }).providers as Record<string, any>)[nativeProvider.name]?.models?.[0];
  expect(nativeProfileModel).not.toHaveProperty('reasoningEfforts');
  expect(nativeProfileModel).not.toHaveProperty('compat');

  // Structured probe error carries diagnostic code, http_status, and failed_model without leaking secrets.
  f.probe.mockRejectedValueOnce(new ModelSetupError('model_not_found', 'Model not found', undefined, { http_status: 404, failed_model: 'ghost-model' }));
  await f.save({ provider: provider.name, api_key: '', base_url:provider.base_url, models: [{ id: 'ghost-model' }] });
  await f.done('failed');
  const failedStatus = await f.setup.handle({ action: 'status' });
  expect(failedStatus.operation?.error).toMatchObject({
    code: 'model_not_found',
    http_status: 404,
    failed_model: 'ghost-model',
  });
}));

it('registers all ChatGPT subscription models on login with the flagship model first as default_model', async () => fixture(async f => {
  f.runtime.request.mockImplementation(async (method: string, _value: any): Promise<any> => {
    if (method === 'model.setup.catalog') {
      return [
        {
          provider: 'openai-codex',
          display_name: 'ChatGPT',
          models: [
            { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' },
            { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' },
            { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' },
          ],
        },
      ];
    }
    if (method === 'model.setup.test') {
      return {
        resolved_models: [
          { id: 'gpt-6.2-sol', reasoning: { default: 'medium', levels: ['low', 'medium', 'high', 'xhigh', 'max'] } },
          { id: 'gpt-6.2-astra', reasoning: { default: 'medium', levels: ['low', 'medium', 'high'] } },
        ],
      };
    }
    return {};
  });

  await f.setup.handle({
    action: 'login',
    revision: f.config.modelRevision,
    provider: 'openai-codex',
    model: 'gpt-6.2-sol',
  });
  await f.done();

  const chatgptProvider = f.config.value.llm.providers.find(p => p.name === 'openai-codex')!;
  expect(chatgptProvider.display_name).toBe('ChatGPT');
  expect(chatgptProvider.models.map(m => m.id)).toEqual(['gpt-6.2-sol', 'gpt-5.6-luna', 'gpt-6.2-astra']);
  expect(f.config.value.llm.default_model).toBe('openai-codex/gpt-6.2-sol');
  const astra = chatgptProvider.models.find(m => m.id === 'gpt-6.2-astra')!;
  expect(astra.reasoning).toBeUndefined();
  expect(astra.observed_reasoning).toEqual({
    version: BUILTIN_MODEL_CATALOG_VERSION,
    default: 'medium',
    levels: ['low', 'medium', 'high'],
  });
}));

it('holds verified API edits for their own confirmation and rejects stale cancellation', async () => fixture(async f => {
  await f.save({action:'verify_save', operation_id:'first'});
  const phase = async () => (await f.setup.handle({action:'status'})).operation?.phase;
  await expect.poll(phase).toBe('verified');
  expect(f.config.value.llm.providers).toHaveLength(0);
  await f.setup.handle({action:'cancel',operation_id:'first'});
  await f.done('cancelled');
  await f.save({action:'verify_save',operation_id:'second'});
  await expect.poll(phase).toBe('verified');
  await f.setup.handle({action:'cancel',operation_id:'first'});
  await f.setup.handle({action:'confirm_save',operation_id:'second'});
  await f.done();
  expect(f.probe).toHaveBeenCalledTimes(2);
  expect(f.config.value.llm.providers).toHaveLength(1);
}));

it('requires explicit consent for a timed out service check and never overrides authentication failure', async () => fixture(async f => {
  f.probe.mockRejectedValueOnce(new ModelSetupError('verification_timeout','timeout'));
  await f.save({action:'verify_save',operation_id:'slow'});
  await expect.poll(async () => (await f.setup.handle({action:'status'})).operation?.phase).toBe('unverified');
  await f.setup.handle({action:'confirm_save',operation_id:'slow'});
  expect(f.config.value.llm.providers).toHaveLength(0);
  await f.setup.handle({action:'confirm_save',operation_id:'slow',allow_unverified:true});
  await f.done();
  expect((await f.setup.handle({action:'status'})).operation?.unverified).toBe(true);
  f.probe.mockRejectedValueOnce(new ModelSetupError('auth_failed','rejected'));
  await f.save({action:'verify_save',operation_id:'failed'});
  await f.done('failed');
  await f.setup.handle({action:'confirm_save',operation_id:'failed',allow_unverified:true});
  expect(f.config.value.llm.providers).toHaveLength(1);
}));

it('reuses a setup reply exactly once and binds short-lived proof to the live model route', async () => fixture(async f => {
  const {RuntimeVerification} = await import('../src/runtime-verification.js');
  const checks = new RuntimeVerification(f.config,f.runtime,f.setup);
  await f.save({action:'verify_save',operation_id:'setup'});
  await expect.poll(async () => (await f.setup.handle({action:'status'})).operation?.phase).toBe('verified');
  await f.setup.handle({action:'confirm_save',operation_id:'setup'});
  await f.done();
  const probe = {action:'verify',verification_id:'next',main_runtime:'dsh',setup_operation_id:'setup'} as const;
  const route = f.config.runtime({agent_id:'sample',workspace_root:f.home,work_mode:'global'});
  const different=await checks.handle({...probe, verification_id:'effort', reasoning_effort:'high'});
  expect(different.status).toBe('verified');
  expect(f.runtime.request.mock.calls.filter(([m])=>m==='model.setup.verify')).toHaveLength(1);
  f.runtime.request.mockClear();
  const checked=await checks.handle(probe);
  expect(checked.status).toBe('verified');
  expect(f.runtime.request.mock.calls.filter(([m])=>m==='model.setup.verify')).toHaveLength(0);
  expect(await checks.consume(route,{ticket:checked.ticket!})).toBe(true);
  expect(await checks.consume(route,{ticket:checked.ticket!})).toBe(false);
  const second=await checks.handle({...probe,verification_id:'second'});
  expect(f.runtime.request.mock.calls.filter(([m])=>m==='model.setup.verify')).toHaveLength(1);
  expect(await checks.consume({...route,model:'other'},{ticket:second.ticket!})).toBe(false);
  f.runtime.request.mockResolvedValueOnce({code:'auth_failed'});
  expect(await checks.handle(probe)).toEqual({status:'failed',code:'auth_failed'});
  f.runtime.request.mockResolvedValueOnce({code:'verification_timeout'});
  const timeout=await checks.handle(probe);
  expect(timeout.status).toBe('timeout');
  expect(await checks.consume(route,{ticket:timeout.ticket!})).toBe(false);
}));

it('only credits models actually verified in this edit and never overrides an edit timeout', async () => fixture(async f => {
  await f.save(); await f.done();
  const provider = f.config.value.llm.providers[0]!;
  const edit = {provider:provider.name, action:'verify_save', api_key:'', display_name:'Label'};
  f.probe.mockClear();
  await f.save({...edit,operation_id:'label'});
  await f.done();
  expect(f.probe).not.toHaveBeenCalled();
  expect(f.setup.consumeVerification('label', provider.models[0]!.name)).toBe(false);
  const models = [{id:'shared-model'}, {id:'second'}];
  await f.save({...edit, operation_id:'add', models});
  await expect.poll(async () => (await f.setup.handle({action:'status'})).operation?.phase).toBe('verified');
  await f.setup.handle({action:'confirm_save',operation_id:'add'});
  await f.done();
  expect(f.probe.mock.calls.map(([input])=>input.models)).toEqual([['second']]);
  expect(f.setup.consumeVerification('add', provider.models[0]!.name)).toBe(false);
  expect(f.setup.consumeVerification('add', f.config.value.llm.providers[0]!.models[1]!.name)).toBe(true);
  const revision = f.config.modelRevision;
  f.probe.mockRejectedValueOnce(new ModelSetupError('verification_timeout','timeout'));
  await f.save({...edit,operation_id:'rotate',models,api_key:'new-key'});
  await f.done('failed');
  expect(f.probe.mock.calls.at(-1)?.[0].models).toEqual(['shared-model','second']);
  expect(f.config.modelRevision).toBe(revision);
}));

it('allows keyless non-Gemini custom APIs on non-loopback hosts without waking DSH catalog or credential before probing', async () => fixture(async f => {
  await f.save({
    action: 'verify_save',
    operation_id: 'vm-host-keyless',
    base_url: 'http://10.0.2.2:18082/v1',
    api_key: '',
    models: [{ id: 'local-llm' }],
  });
  await expect.poll(async () => (await f.setup.handle({ action: 'status' })).operation?.phase).toBe('verified');
  // Neither model.setup.catalog nor model.setup.credential should be called before confirmation for a brand-new custom API.
  expect(f.runtime.request.mock.calls.some(([method]) => method === 'model.setup.catalog')).toBe(false);
  expect(f.runtime.request.mock.calls.some(([method]) => method === 'model.setup.credential')).toBe(false);
  expect(f.probe.mock.calls[0]?.[0].api_key).toBe('nano-local-proxy');

  await f.setup.handle({ action: 'confirm_save', operation_id: 'vm-host-keyless' });
  await f.done();
  const provider = f.config.value.llm.providers[0]!;
  expect(provider.base_url).toBe('http://10.0.2.2:18082/v1');
  expect(provider.credential_stored).toBe(false);
  const staged = f.runtime.request.mock.calls.find(([method]) => method === 'model.setup.stage')![1];
  expect(staged.api_key).toBe('nano-local-proxy');
}));

it('maps local DSH unavailability during stage/credential to verifier_unavailable and never leaks sticky catalog_error onto status', async () => fixture(async f => {
  const originalImpl = f.runtime.request.getMockImplementation()!;
  // 1. Live catalog failure on a built-in provider call surfaces catalog_error only on that call, not permanently on status.
  f.runtime.request.mockImplementation(async (method: string, value: any) => {
    if (method === 'model.setup.catalog') throw new Error('DSH runtime unavailable');
    if (method === 'model.setup.credential') throw new Error('DSH runtime unavailable');
    return originalImpl(method, value);
  });
  const builtInAttempt = await f.save({
    source: 'openai',
    base_url: undefined,
    protocol: undefined,
    api_key: 'sk-test',
    models: [{ id: 'gpt-4o' }],
  });
  expect(builtInAttempt.catalog_error).toBeTruthy();
  await f.done('failed');
  const afterFailure = await f.setup.handle({ action: 'status' });
  expect(afterFailure.catalog_error).toBeUndefined();
  expect(afterFailure.catalog.length).toBeGreaterThan(0);
  expect(afterFailure.operation?.error?.code).toBe('verifier_unavailable');

  // 2. Custom API probe succeeds, then stage hits a crashed resident DSH -> verifier_unavailable (not connection_failed).
  f.runtime.request.mockImplementation(async (method: string, value: any) => {
    if (method === 'model.setup.stage') throw new Error('RPC connection closed');
    return originalImpl(method, value);
  });
  await f.save({
    base_url: 'http://10.0.2.2:18082/v1',
    api_key: '',
    models: [{ id: 'local-llm' }],
  });
  await f.done('failed');
  const afterStageCrash = await f.setup.handle({ action: 'status' });
  expect(afterStageCrash.operation?.error?.code).toBe('verifier_unavailable');
}));

it('does not call model.setup.cancel on runtime when cancelling custom API probe, and maps discover runtime failure to verifier_unavailable', async () => fixture(async f => {
  let release!: () => void;
  f.probe.mockImplementationOnce((_v, signal) => new Promise<void>((resolve, reject) => {
    release = resolve;
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  await f.save({ action: 'verify_save', operation_id: 'cancel-custom', base_url: 'http://10.0.2.2:18082/v1', api_key: '' });
  await expect.poll(() => typeof release).toBe('function');
  f.runtime.request.mockClear();

  await f.setup.handle({ action: 'cancel', operation_id: 'cancel-custom' });
  await f.done('cancelled');
  expect(f.runtime.request.mock.calls.some(([method]) => method === 'model.setup.cancel')).toBe(false);

  f.runtime.request.mockRejectedValueOnce(new Error('DSH runtime unavailable'));
  const discoverRes = await f.setup.handle({
    action: 'discover',
    protocol: 'openai-completions',
    base_url: 'http://10.0.2.2:18082/v1',
  });
  expect(discoverRes.error?.code).toBe('verifier_unavailable');
}));

it('keeps an in-use identity across an upstream rename and stages the actual next route', async () => fixture(async f => {
  await f.save(); await f.done();
  const {name:provider,models:[old]} = f.config.value.llm.providers[0]!;
  f.config.value.agents.push({agent_id:'a', title:'Helper', workspace_root:f.home, skills_selection_mode:'explicit_denylist'});
  const status = await f.setup.handle({action:'status'});
  const edit = {provider,api_key:'',usage_revision:status.usage_revision,models:[{id:'renamed', original_name:old!.name}]};
  expect((await f.save(edit)).error).toBeUndefined();
  await f.done();
  expect(status.services[0]!.models[0]!.usage.map(u => u.role)).toEqual(expect.arrayContaining(['inherited','system:default','system:auto_approval']));
  expect(f.probe.mock.calls.at(-1)?.[0].models).toEqual(['renamed']);
  expect(f.config.value.llm.default_model).toBe(old!.name);
  expect(f.config.value.agents[0]!.default_model).toBeUndefined();
  expect(f.runtime.request.mock.calls.findLast(([m]) => m === 'model.setup.routes')?.[1].routes).toMatchObject([{agentId:'a', model:'renamed'}]);
  const refreshed = await f.setup.handle({action:'status'});
  expect((await f.save({...edit,usage_revision:refreshed.usage_revision,models:[{id:'x',original_name:'forged'}]})).error?.code).toBe('invalid');
  expect((await f.save({...edit,usage_revision:refreshed.usage_revision,models:[...edit.models,{id:'x',original_name:old!.name}]})).error?.code).toBe('invalid');
}));

it('replaces active model references atomically, preserving inheritance and rejecting a stale usage snapshot', async () => fixture(async f => {
  await f.save({models:[{id:'one'},{id:'two'},{id:'other'}]}); await f.done();
  const {name:provider, models} = f.config.value.llm.providers[0]!;
  const from=models[0]!.name, to=models[1]!.name;
  f.config.value.llm.tool_approval_model = from;
  const common = {workspace_root:f.home, skills_selection_mode:'explicit_denylist',work_mode:'global' as const};
  const worker_policy = {default_runtime:'dsh' as const,allowed_runtimes:['dsh' as const],runtime_models:{dsh:{default_model:from,allowed_models:[from]}}};
  f.config.value.agents.push({...common,agent_id:'a',worker_policy,model_fallbacks:[models[2]!.name]},
    {...common,agent_id:'b',default_model:from,execution_mode:'native',worker_policy});
  const status=await f.setup.handle({action:'status'});
  const edit = {provider,api_key:'',usage_revision:status.usage_revision,models:[{id:'two'},{id:'other'}], replacements:[{from,to}]};
  expect((await f.save({...edit,replacements:[{from,to:models[2]!.name}]})).error?.code).toBe('invalid');
  f.config.value.agents[0]!.default_model=from;
  expect((await f.save(edit)).error?.code).toBe('conflict');
  delete f.config.value.agents[0]!.default_model;
  vi.spyOn(f.config as any,'writeFile').mockRejectedValueOnce(new Error('disk failed'));
  expect((await f.save(edit)).error).toBeUndefined(); await f.done('failed');
  expect(f.config.value.llm.default_model).toBe(from);
  expect(f.runtime.request.mock.calls.findLast(([m])=>m==='model.setup.routes')?.[1].routes[0].model).toBe('one');
  await f.save(edit); await f.done();
  const saved = (await NodeConfiguration.read(f.path)).value;
  expect(saved.llm).toMatchObject({default_model:to,tool_approval_model:to});
  expect(saved.agents[0]!.default_model).toBeUndefined();
  expect(saved.agents[0]!.worker_policy?.runtime_models?.dsh).toEqual({default_model:to,allowed_models:[to]});
  expect(saved.agents[1]!.default_model).toBe(to);
  expect(saved.agents[1]!.worker_policy).toEqual(worker_policy);
  // A second operation can replace the receipt before IM has observed the first.
  await f.save({provider,api_key:'',models:[{id:'two'},{id:'other'}],display_name:'Changed'});
  await f.done();
  expect((await f.setup.handle({action:'status'})).operation?.changed_agents).toEqual(['a','b']);
}));

it('rechecks usage after verification and before staging, even when the model revision is unchanged',async()=>fixture(async f=>{
  await f.save(); await f.done();
  const before=await f.setup.handle({action:'status'});
  const provider=before.services[0]!;
  const operation_id='pending-rename';
  await f.save({action:'verify_save',operation_id,provider:provider.provider,api_key:'',usage_revision:before.usage_revision,
    models:[{id:'next',original_name:provider.models[0]!.name}]});
  await expect.poll(async()=>(await f.setup.handle({action:'status'})).operation?.phase).toBe('verified');
  f.config.value.agents.push({agent_id:'new-owner',workspace_root:f.home,skills_selection_mode:'explicit_denylist'});
  f.runtime.request.mockClear();
  await f.setup.handle({action:'confirm_save',operation_id});
  await f.done('failed');
  expect((await f.setup.handle({action:'status'})).operation?.error?.code).toBe('conflict');
  expect(f.runtime.request.mock.calls.some(([m])=>m==='model.setup.stage')).toBe(false);
  expect(f.config.modelRevision).toBe(before.revision);
}));

it('rejects a foreign row identity and incompatible or incomplete replacements before moving to another service',async()=>fixture(async f=>{
  await f.save({models:[{id:'shared-model',input:['text','image'],context_window:8192},{id:'backup'}]});await f.done();
  await f.save({models:[{id:'shared-model',input:['text'],context_window:2048},{id:'compatible',input:['text','image'],context_window:8192},{id:'other'}]});await f.done();
  const [source,target]=f.config.value.llm.providers;
  const from=source!.models[0]!.name, backup=source!.models[1]!.name;
  f.config.value.agents.push({agent_id:'a',default_model:from,model_fallbacks:[backup],workspace_root:f.home,skills_selection_mode:'explicit_denylist'});
  const {revision,usage_revision}=await f.setup.handle({action:'status'});
  const remove={action:'remove' as const,revision,usage_revision,provider:source!.name};
  const to=target!.models[1]!.name;
  const replacements=[{from,to},{from:backup,to:target!.models[2]!.name}];
  expect((await f.save({...remove,action:'save',models:[{id:'renamed',original_name:to}]})).error?.code).toBe('invalid');
  expect((await f.setup.handle({...remove,replacements:[{from,to}]})).error?.code).toBe('in_use');
  expect((await f.setup.handle({...remove,replacements:[...replacements,{from,to}]})).error?.code).toBe('invalid');
  expect((await f.setup.handle({...remove,replacements:[{from,to:target!.models[0]!.name},replacements[1]!]})).error?.code).toBe('invalid');
  expect(f.config.modelRevision).toBe(revision);
  const original=f.runtime.request.getMockImplementation()!;
  let fail = true;
  f.runtime.request.mockImplementation(async(method,value)=>{
    if (method==='model.setup.routes' && fail) {fail=false;throw new Error('partition could not apply');}
    return original(method,value);
  });
  await f.setup.handle({...remove,replacements}); await f.done('failed');
  expect(f.config.modelRevision).toBe(revision);
  expect(f.config.value.agents[0]?.default_model).toBe(from);
  expect(f.runtime.request.mock.calls.findLast(([m])=>m==='model.setup.routes')?.[1].routes[0]).toMatchObject({
    provider:source!.name,model:'shared-model',modelFallbacks:[{model:'backup'}],
  });
  await f.setup.handle({...remove,replacements}); await f.done();
  expect(f.config.value.agents[0]).toMatchObject({default_model:to,model_fallbacks:[target!.models[2]!.name]});
  expect((await f.setup.handle({action:'status'})).operation?.changed_agents).toEqual(['a']);
}));

it('does not block labels, reordering or unrelated additions on an active assistant',async()=>fixture(async f=>{
  const existing = [{id:'a'},{id:'b'}];
  await f.save({models:existing}); await f.done();
  const provider = f.config.value.llm.providers[0]!;
  f.config.value.agents.push({agent_id:'a',workspace_root:f.home,skills_selection_mode:'explicit_denylist'});
  const hold = vi.fn(async () => {throw new ModelSetupError('busy','An assistant is working or being updated. Try again when it is idle.');});
  Object.assign(f.runtime,{holdModelRoutes:hold});
  const edit={provider:provider.name,api_key:'',models:[{id:'b',display_name:'Label'},{id:'a'}]};
  await f.save(edit); await f.done();
  await f.save({...edit,models:[...edit.models,{id:'extra'}]}); await f.done();
  expect(hold).not.toHaveBeenCalled();
  const current = f.config.modelRevision;
  await f.save({...edit,models:[...edit.models,{id:'extra'}],base_url:'http://localhost:1234/other'});await f.done('failed');
  expect((await f.setup.handle({action:'status'})).operation?.error?.code).toBe('busy');
  expect(f.config.modelRevision).toBe(current);
  expect(hold).toHaveBeenCalledOnce();
}));

const official = 'deepseek-official';
const pro = 'deepseek-v4-pro';
const flash = 'deepseek-flash';
const officialReasoning = { levels: ['off', 'low', 'high', 'max'], default: 'high' };

it('uses current official capabilities on cold start without mutating previous service or Agent references', async () => fixture(async f => {
  const legacy = { name: 'deepseek', native: true, base_url: 'https://api.deepseek.com/v1/', models: [
    { name: 'legacy-pro', id: pro, reasoning: { levels: ['off', 'high', 'max'] } },
    { name: 'legacy-flash', id: flash, reasoning: { levels: ['off', 'low', 'high', 'max'] } },
  ] };
  f.config.value.llm = { default_model: 'legacy-pro', tool_approval_model: 'legacy-flash', providers: [legacy] };
  const initial = structuredClone(f.config.value.llm);
  expect(providerProfiles(initial).providers).toEqual({
    [official]: { legacyDeepSeek: true, models: [{ id: pro }, { id: flash }] },
  });
  const draft = { agent_id: 'a', workspace_root: f.home, model_fallbacks: ['legacy-flash'] };
  const runtime = f.config.runtime(draft);
  expect(runtime).toMatchObject({
    provider: official, model: pro, reasoningEffort: 'high',
    modelFallbacks: [{ provider: official, model: flash, reasoningEffort: 'high' }],
    approval: { reviewer: { provider: official, model: flash } },
  });
  expect(f.config.effectiveGuardrailReviewer()).toEqual({ provider: official, model: flash });
  for (const reasoning_effort of officialReasoning.levels) {
    expect(f.config.runtime({ ...draft, reasoning_effort }).reasoningEffort).toBe(reasoning_effort);
  }
  expect(() => f.config.runtime({ ...draft, reasoning_effort: 'medium' })).toThrow(/Unsupported reasoning/);
  const configured = { kind: 'selectable', ...officialReasoning };
  const status = await f.setup.handle({ action: 'status' });
  expect(f.runtime.request).not.toHaveBeenCalled();
  expect(status.services[0]).toMatchObject({ provider: 'deepseek', source: official, models: [
    { name: 'legacy-pro', reasoning: configured }, { name: 'legacy-flash', reasoning: configured },
  ] });
  expect(status.catalog.find(item => item.provider === official)?.models.find(item => item.id === pro)?.reasoning).toEqual(configured);
  const caps = projectCapabilities({ tools: [], skills: [] }, f.config.value, runtime);
  expect(caps.commands.find(item => item.name === 'effort')?.description).toContain('off, low, high, max');
  expect(caps.models[0]).toMatchObject({ provider: 'deepseek', name: 'legacy-pro', reasoning: configured });
  expect(registeredDshModelDescriptors(f.config.value)[0]).toMatchObject({
    name: 'legacy-pro', provider: official, reasoningEffort: 'high', reasoningEfforts: officialReasoning.levels,
  });
  await expect(f.config.resolve({
    ...draft, work_mode: 'global', features: { task_graph: false }, worker_policy: {
      allowed_runtimes: ['dsh'], default_runtime: 'dsh',
      runtime_models: { dsh: { default_model: 'legacy-pro', reasoning_effort: 'low' } },
    },
  }, true)).resolves.toMatchObject({ worker_policy: { runtime_models: { dsh: { reasoning_effort: 'low' } } } });
  expect(f.config.value.llm).toEqual(initial);
  expect((await f.config.persistRuntimeSettings({ tool_approval_model: 'legacy-pro' })).approvalReviewer).toEqual({ provider: official, model: pro });
}));

it('keeps manual capability overrides and never projects the official model onto a proxy or custom API', async () => fixture(async f => {
  const models = [{ name: 'local-pro', id: pro }];
  const providers = [
    { name: 'deepseek', native: true, base_url: 'https://proxy.test/v1', models },
    { name: official, native: true, models: [
      { name: 'direct-pro', id: pro, reasoning: 'fixed' },
      { name: 'direct-flash', id: flash, reasoning: { default: 'low', levels: ['low', 'high'] } },
    ] },
    { name: 'custom', native: false, base_url: 'https://api.deepseek.com/v1', models: [{ name: 'custom-pro', id: pro }] },
  ];
  f.config.value.llm = { default_model: 'local-pro', providers };
  const profiles = providerProfiles(f.config.value.llm).providers;
  expect(profiles.deepseek).toMatchObject({ baseURL: 'https://proxy.test/v1', api: 'openai-completions' });
  expect(profiles[official]).toEqual({ models: [{ id: pro }, { id: flash }],
    effortOverrides: { [pro]: {}, [flash]: {low:'low',high:'high'} } });
  const mapped = {name:'deepseek',native:true,models:[{name:'mapped',id:pro,reasoning_efforts:{off:null,medium:'low',high:'max'}}]};
  expect(providerProfiles({default_model:'mapped',providers:[mapped]}).providers[official]).toMatchObject({
    effortOverrides:{ [pro]: {off:'off',medium:'low',high:'max'} },
  });
  const status = await f.setup.handle({ action: 'status' });
  expect(status.services[0]?.source).toBe('deepseek');
  expect(status.services[0]?.models[0]?.reasoning).toBeUndefined();
  expect(status.services[1]?.models.map(item => item.reasoning)).toEqual([
    { kind: 'fixed' }, { kind: 'selectable', levels: ['low', 'high'], default: 'low' },
  ]);
  expect(status.services[2]?.models[0]?.reasoning).toBeUndefined();
  expect(() => providerProfiles({ default_model: '', providers: [{ ...providers[2]!, name: official }] })).toThrow(/reserved/);
  expect(() => providerProfiles({ default_model: '', providers: [{ ...providers[1]!, base_url: 'https://proxy.test' }] })).toThrow(/reserved/);
  await expect(f.config.resolve({
    agent_id: 'a', workspace_root: f.home, work_mode: 'global', features: { task_graph: false }, worker_policy: {
      allowed_runtimes: ['dsh'], default_runtime: 'dsh',
      runtime_models: { dsh: { default_model: 'direct-pro', reasoning_effort: 'low' } },
    },
  }, true)).rejects.toThrow(/reasoning effort/);
  const edit = { provider: 'deepseek', protocol: undefined, api_key: '', models: [{ id: pro }] };
  expect((await f.save({ ...edit, base_url: undefined })).error?.code).toBe('invalid');
  expect((await f.save({ ...edit, base_url: 'https://api.deepseek.com' })).error?.code).toBe('invalid');
  await f.save({ ...edit, base_url: 'https://proxy.test/v1' });
  await f.done();
  expect(f.runtime.request).toHaveBeenCalledWith('model.setup.credential', { provider: 'deepseek' });
  expect(f.probe).not.toHaveBeenCalled();
  for (const base_url of ['http://api.deepseek.com', 'https://api.deepseek.com.bad.test', 'https://u:p@api.deepseek.com', 'https://api.deepseek.com:8443']) {
    expect((await f.save({ ...edit, provider: official, base_url })).error?.code).toBe('invalid');
  }
}));

it('edits a legacy official service using canonical credentials, rejects duplicate creation and restores both records on failure', async () => fixture(async f => {
  const original = { name: 'deepseek', native: true, credential_stored: true, models: [{ name: 'old', id: pro }] };
  f.config.value.llm = { default_model: 'old', providers: [original] };
  const credentials = { record: { kind: 'api-key', key: 'current' }, legacyRecord: null };
  f.runtime.request.mockImplementation(async method => {
    if (method === 'model.setup.catalog') return [{ provider: official, models: [{ id: pro }] }];
    if (method === 'model.setup.credential') return credentials;
    return {};
  });
  const input = { source: official, base_url: undefined, protocol: undefined, models: [{ id: pro }, { id: flash }] };
  expect((await f.save(input)).error?.code).toBe('invalid');
  await f.save({ ...input, provider: 'deepseek', api_key: '' });
  await f.done();
  expect(f.runtime.request).toHaveBeenCalledWith('model.setup.credential', { provider: official });
  expect(f.probe.mock.calls[0]?.[0]).toMatchObject({
    provider: official, models: [flash], api_key: 'current', reasoning_efforts: { [flash]: 'high' },
    providers: { [official]: { legacyDeepSeek: true, models: [{ id: pro }, { id: flash }] } },
  });
  expect(f.config.value.llm.providers[0]?.models[0]?.name).toBe('old');
  expect(f.runtime.request.mock.calls.find(([method]) => method === 'model.setup.stage')?.[1]).not.toHaveProperty('api_key');
  vi.spyOn(f.config as any, 'writeFile').mockRejectedValueOnce(new Error('disk failed'));
  await f.save({ ...input, provider: 'deepseek', api_key: 'rotated' });
  await f.done('failed');
  expect(f.probe.mock.calls.at(-1)?.[0].models).toEqual([pro, flash]);
  expect(f.runtime.request).toHaveBeenCalledWith('model.setup.restore', expect.objectContaining({ provider: official, ...credentials }));
  await f.setup.handle({ action: 'remove', provider: 'deepseek', revision: f.config.modelRevision });
  await f.done();
  expect(f.runtime.request).toHaveBeenCalledWith('model.setup.stage', expect.objectContaining({ provider: official, providers: {} }));
}));

it('publishes authenticated model candidates only after commit and fences late replies across key changes and removal', async () => fixture(async f => {
  const base = { provider: official, display_name: 'DeepSeek', models: [{ id: pro, reasoning: officialReasoning }] };
  const request = f.runtime.request.getMockImplementation()!;
  f.runtime.request.mockImplementation(async (method, params) => method === 'model.setup.catalog' ? [base] : request(method, params));
  const options = { source: official, base_url: undefined, protocol: undefined, models: [{ id: pro }] };
  const ids = async () => (await f.setup.handle({ action: 'status' })).catalog.find(item => item.provider === official)?.models.map(item => item.id);
  const resolved = (id: string) => ({ deepseek_models: [...base.models, { id, reasoning: officialReasoning }] });
  f.probe.mockResolvedValueOnce(resolved('private-a') as any);
  await f.save(options);
  await f.done();
  expect(await ids()).toContain('private-a');
  expect(f.config.value.llm.providers[0]?.models.map(item => item.id)).toEqual([pro]);
  f.probe.mockResolvedValueOnce(resolved('cancelled') as any);
  await f.save({ ...options, action: 'verify_save', operation_id: 'rotate', provider: official, api_key: 'revoked' });
  await expect.poll(async () => (await f.setup.handle({ action: 'status' })).operation?.phase).toBe('verified');
  expect(await ids()).toEqual([pro, 'private-a']);
  await f.setup.handle({ action: 'cancel', operation_id: 'rotate' });
  await f.done('cancelled');
  expect(await ids()).toEqual([pro, 'private-a']);
  const old = Promise.withResolvers<unknown>();
  f.runtime.request.mockImplementationOnce(() => old.promise);
  const refresh = f.setup.refreshCatalog();
  f.probe.mockResolvedValueOnce(resolved('private-b') as any);
  await f.save({ ...options, provider: official, api_key: 'next-key' });
  await f.done();
  old.resolve([{ ...base, models: resolved('obsolete').deepseek_models }]);
  await refresh;
  f.runtime.request.mockClear();
  expect(await ids()).toEqual([pro, 'private-b']);
  expect(f.runtime.request).not.toHaveBeenCalled();
  await f.setup.handle({ action: 'remove', provider: official, revision: f.config.modelRevision });
  await f.done();
  expect(await ids()).not.toContain('private-b');
}));

it('keeps explicit official defaults even when every native level is selected, including on old services', async () => fixture(async f => {
  for (const name of [official, 'deepseek']) {
    const model = {name:'direct-flash',id:flash,reasoning:{...officialReasoning,default:'low'}};
    f.config.value.llm = {default_model:model.name, providers:[{name, native:true, models:[model]}]};
    const status = await f.setup.handle({action:'status'});
    expect(status.services[0]?.models[0]?.reasoning).toMatchObject({kind:'selectable',default:'low'});
    expect(f.config.runtime({agent_id:'review',workspace_root:f.home}).reasoningEffort).toBe('low');
    expect(registeredDshModelDescriptors(f.config.value)[0]?.reasoningEffort).toBe('low');
  }
}));

it('rejects fictional official capabilities and preserves the legacy reply budget through an edit', async () => fixture(async f => {
  const edited = {id:pro,context_window:65536,max_tokens:512,input:['text','image']};
  const options = {source:official,base_url:undefined,protocol:undefined};
  for (const extra of [{context_window:65536},{max_tokens:512},{input:['text','image']}]) {
    const attempt = await f.save({...options,models:[{id:pro,...extra}]});
    expect(attempt.error?.code).toBe('invalid');
  }
  const invalid = await f.save({...options,models:[edited]});
  expect(invalid.error?.code).toBe('invalid');
  expect(f.probe).not.toHaveBeenCalled();
  expect(f.config.value.llm.providers).toHaveLength(0);
  const stored = {...edited, name:'kept-pro'};
  const previous = {...stored,reasoning:{levels:['off','high','max']}};
  f.config.value.llm = {default_model:stored.name, providers:[{name:'deepseek',native:true,models:[previous]}]};
  const status = await f.setup.handle({action:'status'});
  const facts = status.catalog.find(c => c.provider===official)!.models.find(m=>m.id===pro)!;
  expect(status.services[0]?.models[0]).toMatchObject({
    input:facts.inputModalities,context_window:facts.contextWindow,max_tokens:512,reply_limit:512,legacy_capabilities:true,
  });
  for (const model of [{id:pro}, edited, {id:pro,max_tokens:facts.maxTokens}, {id:pro,context_window:facts.contextWindow,max_tokens:512,input:facts.inputModalities}]) {
    await f.save({...options,provider:'deepseek',api_key:'',models:[model]});
    await f.done();
    const stage = f.runtime.request.mock.calls.findLast(([method])=>method==='model.setup.stage')?.[1];
    expect(stage.providers[official].models).toEqual([{id:pro,maxTokens:512}]);
    expect((await NodeConfiguration.read(f.path)).value.llm.providers[0]?.models[0]).toMatchObject(stored);
  }
  expect(f.probe).not.toHaveBeenCalled();
}));

it('edits and clears only the saved official reply limit without testing models or replacing the key', async () => fixture(async f => {
  const models = [{name:'legacy-pro', id:pro, max_tokens:512}, {name:'legacy-flash', id:flash, max_tokens:300000}];
  f.config.value.llm = {default_model:'legacy-pro',providers:[{name:'deepseek',native:true,credential_stored:true,models}]};
  f.runtime.request.mockImplementation(async method => method === 'model.setup.credential'
    ? {record:{kind:'api-key',key:'existing'}} : {});
  const initial = await f.setup.handle({action:'status'});
  expect(initial).toMatchObject({supports_reply_limit:true,services:[{models:[{reply_limit:512},{reply_limit:300000}]}]});
  for (const reply_limit of [1024, null]) {
    const change = await f.setup.handle({action:'verify_save',operation_id:'budget',revision:f.config.modelRevision,
      provider:'deepseek',models:[{id:pro,reply_limit},{id:flash}]});
    expect(change.error).toBeUndefined();
    await f.done();
    const saved = (await NodeConfiguration.read(f.path)).value.llm;
    expect(saved.default_model).toBe('legacy-pro');
    expect(saved.providers[0]?.models[0]).toMatchObject({name:'legacy-pro',id:pro});
    expect(saved.providers[0]?.models[0]?.max_tokens).toBe(reply_limit ?? undefined);
    expect(saved.providers[0]?.models[1]?.max_tokens).toBe(300000);
    const current = await f.setup.handle({action:'status'});
    expect(current.services[0]?.models[0]?.reply_limit ?? null).toBe(reply_limit);
    const stage = f.runtime.request.mock.calls.findLast(([method]) => method === 'model.setup.stage')?.[1];
    expect(stage).not.toHaveProperty('api_key');
    expect(stage.providers[official].models[0]).toEqual(reply_limit ? {id:pro,maxTokens:reply_limit} : {id:pro});
  }
  const stale = await f.setup.handle({action:'save',revision:initial.revision,provider:'deepseek',models:[{id:pro,max_tokens:512}]});
  expect(stale.error?.code).toBe('conflict');
  expect(f.probe).not.toHaveBeenCalled();
}));

it('rejects invalid reply limits and keeps the setting exclusive to official DeepSeek', async () => fixture(async f => {
  for (const reply_limit of [0, -1, 1.5, '123', Number.MAX_SAFE_INTEGER + 1]) {
    expect((await f.save({source:official,base_url:undefined,protocol:undefined,models:[{id:pro,reply_limit}]})).error?.code).toBe('invalid');
  }
  for (const reply_limit of [null, 128]) {
    expect((await f.save({models:[{id:pro,reply_limit}]})).error?.code).toBe('invalid');
    expect((await f.save({source:'openai',base_url:undefined,protocol:undefined,models:[{id:'test',reply_limit}]})).error?.code).toBe('invalid');
  }
  expect(f.probe).not.toHaveBeenCalled();
}));

it.each([[], [{id:'new-model'}]].map(models => ({models})))('does not fill missing official facts from the bundle after an authenticated listing $models', async ({models}) => fixture(async f => {
  const service = {name:official,native:true,models:[{id:pro,name:'pro'},{id:flash,name:'flash',max_tokens:512}]};
  f.config.value.llm = {default_model:'pro',providers:[service]};
  f.runtime.request.mockResolvedValueOnce([{provider:official,models}]);
  await f.setup.refreshCatalog();
  const status = await f.setup.handle({action:'status'});
  const [first, second] = status.services[0]!.models;
  expect(status.catalog.find(entry => entry.provider === official)?.models.map(m => m.id)).toEqual(models.map(m => m.id));
  expect(first?.max_tokens).toBeUndefined();
  expect(first?.context_window).toBeUndefined();
  expect(first?.input).toBeUndefined();
  expect(first?.reasoning).toBeUndefined();
  expect(first?.reply_limit ?? null).toBeNull();
  expect(second?.reply_limit).toBe(512);
  expect(second?.context_window).toBeUndefined();
  await f.save({provider:official,base_url:undefined,protocol:undefined,api_key:'',models:[{id:pro},{id:flash,reply_limit:null}]});
  await f.done();
  expect((await f.setup.handle({action:'status'})).services[0]?.models[1]?.reply_limit).toBeNull();
  expect(f.probe).not.toHaveBeenCalled();
}));

it.each([pro, 'newly-listed'])('preserves native reasoning without a manual override on cold reopen of %s', async id => fixture(async f => {
  const facts = {id,contextWindow:1048576,maxTokens:256000,inputModalities:['text'],reasoning:officialReasoning};
  f.probe.mockResolvedValueOnce({resolved_models:[{id,reasoning:officialReasoning}],deepseek_models:[facts]} as any);
  await f.save({source:official,base_url:undefined,protocol:undefined,models:[{id}]});
  await f.done();
  const stage = f.runtime.request.mock.calls.find(([method])=>method==='model.setup.stage')![1].providers;
  const reopened = await NodeConfiguration.read(f.path);
  const config = reopened.value.llm;
  expect(registeredDshModelDescriptors(reopened.value)).toMatchObject([{
    model:id, reasoningEffort:'high', reasoningEfforts:officialReasoning.levels,
  }]);
  expect(config.providers[0]!.models[0]).not.toHaveProperty('reasoning');
  expect(providerProfiles(config).providers).toEqual(stage);
  expect(stage[official]).toEqual({models:[{id}]});
}));

it.each(['before', 'after'])('retains a DeepSeek refresh completed %s another service commits without blocking it', async when => fixture(async f => {
  f.config.value.llm = {default_model:'old-openai',providers:[
    {name:'openai',native:true,models:[{name:'old-openai',id:'test'}]},
    {name:official,native:true,models:[{name:'ds',id:pro}]},
  ]};
  const blocked = Promise.withResolvers<unknown>();
  const atCommit = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const request = f.runtime.request.getMockImplementation()!;
  f.runtime.request.mockImplementation(async (method, params) => {
    if (method === 'model.setup.catalog') return blocked.promise;
    if (method === 'model.setup.stage') { atCommit.resolve(); await release.promise; }
    return request(method, params);
  });
  const refresh = f.setup.refreshCatalog();
  const pending = f.save({source:'openai',provider:'openai',base_url:undefined,protocol:undefined,api_key:'',
    models:[{id:'test',display_name:'renamed'}]});
  try {
    expect(f.runtime.request.mock.calls.filter(([method])=>method==='model.setup.catalog'))
      .toEqual([['model.setup.catalog',{provider:official}]]);
    await pending;
    await atCommit.promise;
    const complete = () => blocked.resolve([{provider:official,models:[{id:'current-listing'}]}]);
    if (when === 'before') { complete(); await refresh; }
    release.resolve();
    await f.done();
    if (when === 'after') { complete(); await refresh; }
    const status = await f.setup.handle({action:'status'});
    expect(status.catalog.find(c=>c.provider===official)?.models.map(m=>m.id)).toEqual(['current-listing']);
  } finally {
    release.resolve();
    blocked.resolve([]);
    await Promise.all([pending, refresh]);
  }
  expect(f.probe).not.toHaveBeenCalled();
}));

it('tracks native listing notifications, retaining the newest snapshot on out-of-order responses', async () => fixture(async f => {
  f.config.value.llm = {default_model:'ds',providers:[{name:official,native:true,models:[{name:'ds',id:pro}]}]};
  const listing = (id: string) => [{provider:official,models:[{id:pro,reasoning:officialReasoning},{id}]}];
  const ids = async () => (await f.setup.handle({action:'status'})).catalog.find(c=>c.provider===official)!.models.map(m=>m.id);
  const notify = f.runtime.onNotification.mock.calls[0]![0];
  f.runtime.request.mockResolvedValueOnce(listing('a'));
  await f.setup.refreshCatalog();
  expect(await ids()).toContain('a');
  const slow = Promise.withResolvers<unknown>();
  f.runtime.request.mockImplementationOnce(()=>slow.promise);
  const previous = f.setup.refreshCatalog();
  f.runtime.request.mockResolvedValueOnce(listing('new-listing'));
  notify('model.setup.catalogChanged',{provider:official});
  await expect.poll(ids).toContain('new-listing');
  slow.resolve(listing('stale'));
  await previous;
  expect(await ids()).toEqual([pro,'new-listing']);
  f.runtime.request.mockRejectedValueOnce(new Error('offline'));
  await f.setup.refreshCatalog().catch(()=>{});
  expect(await ids()).toEqual([pro,'new-listing']);
}));

it('keeps the active authenticated directory when a same-key verifier sees only bundled models', async () => fixture(async f => {
  const options = {source: official, base_url: undefined, protocol: undefined, models: [{id: pro}]};
  await f.save(options);
  await f.done();
  const active = [{id:pro},{id:flash},{id:'visible-to-current-key'}];
  f.runtime.request.mockResolvedValueOnce([{provider:official,models:active}]);
  await f.setup.refreshCatalog();
  f.probe.mockResolvedValueOnce({deepseek_models:[{id:pro},{id:flash}]} as any);
  await f.save({...options, provider:official, api_key:'', models:[{id:pro},{id:flash}]});
  await f.done();
  expect(f.probe).toHaveBeenCalledTimes(2);
  const status = await f.setup.handle({action:'status'});
  expect(status.catalog.find(c=>c.provider===official)?.models.map(m=>m.id)).toEqual(active.map(m=>m.id));
}));

it('clears stale observed_reasoning on in-place native ID rename and blocks reasoning_effort loss before commit', async () => fixture(async f => {
  f.config.value.llm = {
    default_model: 'openai/chat-latest',
    providers: [{
      name: 'openai', native: true, credential_stored: true,
      models: [
        { name: 'openai/chat-latest', id: 'chat-latest', observed_reasoning: { version: BUILTIN_MODEL_CATALOG_VERSION, default: 'medium', levels: ['low', 'medium', 'high'] } },
        { name: 'openai/gpt-4.1', id: 'gpt-4.1' },
      ],
    }],
  };
  f.config.value.agents.push({ agent_id: 'alice', title: 'Alice', workspace_root: f.home, default_model: 'openai/chat-latest', reasoning_effort: 'high', skills_selection_mode: 'explicit_denylist' });
  const status = await f.setup.handle({ action: 'status' });
  // (a) In-place rename to a non-reasoning model must drop stale observed_reasoning and reject with reasoning_effort_in_use before probing.
  const renameRes = await f.save({
    provider: 'openai', source: 'openai', api_key: '', usage_revision: status.usage_revision,
    models: [{ id: 'gpt-4.1-mini', original_name: 'openai/chat-latest' }, { id: 'gpt-4.1', original_name: 'openai/gpt-4.1' }],
  });
  expect(renameRes.error?.code).toBe('reasoning_effort_in_use');
  // (b) Replacing into a non-reasoning model must reject with invalid before probing.
  const replaceRes = await f.save({
    provider: 'openai', source: 'openai', api_key: '', usage_revision: status.usage_revision,
    models: [{ id: 'gpt-4.1', original_name: 'openai/gpt-4.1' }],
    replacements: [{ from: 'openai/chat-latest', to: 'openai/gpt-4.1' }],
  });
  expect(replaceRes.error?.code).toBe('invalid');
  // (c) Without saved reasoning_effort, in-place rename succeeds and clears stale observed_reasoning.
  delete f.config.value.agents[0]!.reasoning_effort;
  const fresh = await f.setup.handle({ action: 'status' });
  const okRes = await f.save({
    provider: 'openai', source: 'openai', api_key: 'sk-test', base_url: '', usage_revision: fresh.usage_revision,
    models: [{ id: 'gpt-4.1-mini', original_name: 'openai/chat-latest' }, { id: 'gpt-4.1', original_name: 'openai/gpt-4.1' }],
  });
  expect(okRes.error).toBeUndefined();
  await f.done();
  expect(f.config.value.llm.providers[0]!.models[0]!.observed_reasoning).toBeUndefined();
}));
