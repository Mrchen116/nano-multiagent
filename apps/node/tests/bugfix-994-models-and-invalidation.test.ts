import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConfigurationInspector } from '@nano/dsh-integration/client';
import { projectModelCatalog } from '../src/capabilities.js';
import { CapabilityRequests } from '../src/capability-requests.js';
import { ModelSetup } from '../src/model-setup.js';
import { NodeConfiguration, type NodeConfigurationFile } from '../src/configuration.js';

const temps: string[] = [];
afterEach(async () => {
  while (temps.length) await rm(temps.pop()!, { recursive: true, force: true });
});

describe('bugfix-994 pure-memory model catalog projection and reasoning cache', () => {
  it('projects models, explicit reasoning, cached runtime reasoning fallback, and unprobed models without inspector I/O', () => {
    const node = {
      llm: {
        default_model: 'openai/gpt-6.2',
        tool_approval_model: 'openai/gpt-6.1',
        providers: [
          {
            name: 'openai',
            display_name: 'OpenAI',
            models: [
              { name: 'openai/gpt-6.2', id: 'gpt-6.2', display_name: 'GPT-6.2', reasoning: { levels: ['low', 'medium', 'high'] } },
              { name: 'openai/gpt-6.3', id: 'gpt-6.3', display_name: 'GPT-6.3' },
              { name: 'openai/gpt-6.1', id: 'gpt-6.1', display_name: 'GPT-6.1' },
            ],
          },
        ],
      },
    } as unknown as NodeConfigurationFile;

    const projected = projectModelCatalog(node, undefined, {
      'openai\u0000gpt-6.3': { default: 'medium', levels: ['low', 'medium', 'xhigh'] },
    });

    expect(projected.platform_default_model).toBe('openai/gpt-6.2');
    expect(projected.tool_approval_model).toBe('openai/gpt-6.1');
    expect(projected.models).toEqual([
      {
        name: 'openai/gpt-6.2',
        provider: 'openai',
        display_name: 'GPT-6.2',
        provider_display_name: 'OpenAI',
        reasoning: { kind: 'selectable', default: 'medium', levels: ['low', 'medium', 'high'] },
      },
      {
        name: 'openai/gpt-6.3',
        provider: 'openai',
        display_name: 'GPT-6.3',
        provider_display_name: 'OpenAI',
        reasoning: { kind: 'selectable', default: 'medium', levels: ['low', 'medium', 'xhigh'] },
      },
      {
        name: 'openai/gpt-6.1',
        provider: 'openai',
        display_name: 'GPT-6.1',
        provider_display_name: 'OpenAI',
      },
    ]);
  });

  it('serves CapabilityRequests.modelCatalog() purely from memory, caches runtime model_reasoning by revision, and invalidates cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-994-'));
    temps.push(dir);
    const configPath = join(dir, 'node.json');
    await writeFile(configPath, JSON.stringify({
      node: {},
      agents: [{ agent_id: 'a1', workspace_root: join(dir, 'ws'), skills: [], skills_selection_mode: 'explicit_denylist' }],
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
    const configuration = await NodeConfiguration.read(configPath);
    const inspect = vi.fn().mockResolvedValue({
      tools: [],
      skills: [],
      workflows: [],
      model_reasoning: {
        'p\u0000m2': { default: 'high', levels: ['low', 'high'] },
      },
    });
    const inspector = { inspect, prewarm: vi.fn() } as unknown as ConfigurationInspector;
    const requests = new CapabilityRequests({
      configuration,
      inspector,
      packageManager: undefined as never,
      workerCatalogSnapshot: async () => [{ runtime: 'dsh', label: 'DSH', available: true, configured: true, status: 'ready' }] as never,
    });

    // 1) Before any catalog inspection, modelCatalog() succeeds purely from memory with 0 inspect calls.
    const initial = await requests.modelCatalog();
    expect(inspect).not.toHaveBeenCalled();
    expect(initial.platform_default_model).toBe('p/m1');
    expect(initial.models.map(m => m.name)).toEqual(['p/m1', 'p/m2']);
    expect(initial.models.find(m => m.name === 'p/m2')?.reasoning).toBeUndefined();

    // 2) After a full catalog read populates model_reasoning, modelCatalog() serves the cached reasoning without calling inspect again.
    let replied: unknown;
    await requests.catalog(
      { agent_id: 'a1' },
      { requestId: 'req-1', deadlineAt: Date.now() + 10_000 },
      async (value) => { replied = value; },
    );
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(replied).toMatchObject({ agent_id: 'a1' });

    const warmed = await requests.modelCatalog();
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(warmed.models.find(m => m.name === 'p/m2')?.reasoning).toEqual({
      kind: 'selectable',
      default: 'high',
      levels: ['low', 'high'],
    });
    const runtime = { request: vi.fn(), onNotification: () => () => {} };
    const setup = new ModelSetup(configuration, runtime, undefined, undefined, () => requests.getModelReasoningCache());
    const setupReasoning = async () => (await setup.handle({ action: 'status' })).services[0]?.models[1]?.reasoning;
    expect(await setupReasoning()).toEqual(warmed.models[1]?.reasoning);
    configuration.value.llm.revision = 'replacement';
    expect(await setupReasoning()).toBeUndefined();
    expect(runtime.request).not.toHaveBeenCalled();
    await setup.stop();
    delete configuration.value.llm.revision;

    // 3) Invalidating model reasoning clears the cached fallback immediately.
    requests.invalidateModelReasoning();
    const invalidated = await requests.modelCatalog();
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(invalidated.models.find(m => m.name === 'p/m2')?.reasoning).toBeUndefined();
  });
});
