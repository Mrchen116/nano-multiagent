import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopWorkerProbeItem } from '@nano/product-contracts';
import { NodeConfiguration, type NodeConfigurationFile } from '../src/configuration.js';
import {
  probeExternalCliModels,
  readWorkerModelsCache,
  WorkerModelCatalogManager,
  workerModelsCachePath,
} from '../src/worker-models.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function makeStubScript(dir: string, name: string, scriptBody: string): Promise<string> {
  return writeCliFixture(join(dir, name), scriptBody);
}

function baseNodeConfig(ownerRoot?: string): NodeConfigurationFile {
  return {
    node: {
      node_id: 'node-1',
      node_name: 'Test Node',
      user_id: 'owner-1',
    },
    im_service: { url: 'http://127.0.0.1:8011', token: 'tok-1' },
    llm: {
      default_model: 'deepseek:deepseek-chat',
      providers: [
        {
          name: 'deepseek',
          type: 'openai',
          base_url: 'https://api.deepseek.com/v1',
          api_key_env: 'DEEPSEEK_API_KEY',
          models: [
            { name: 'deepseek:deepseek-chat', id: 'deepseek-chat', display_name: 'DeepSeek Chat' },
            {
              name: 'deepseek:deepseek-reasoner',
              id: 'deepseek-reasoner',
              display_name: 'DeepSeek Reasoner',
              reasoning: { kind: 'effort', default: 'medium', levels: ['low', 'medium', 'high'] },
            },
          ],
        },
      ],
    },
    gateway: {
      worker_runtimes: ['dsh', 'codex', 'claude', 'antigravity'],
      worker_runtime: 'dsh',
      ...(ownerRoot ? { environment: { NANO_OWNER_CONFIG_ROOT: ownerRoot } } : {}),
    },
    agents: [],
  };
}

describe('zero-token worker model discovery, caching, and node configuration validation', () => {
  it('probes Codex (model/list), Claude (control initialize), and Antigravity (temp-dir session/new) with zero LLM tokens', async () => {
    const dir = await makeTempDir('nano-worker-probers-');
    const codexBin = await makeStubScript(
      dir,
      'stub-codex.mjs',
      `
      import { createInterface } from 'node:readline';
      const rl = createInterface({ input: process.stdin });
      rl.on('line', line => {
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\\n');
        } else if (msg.method === 'config/read') {
          process.stdout.write(JSON.stringify({
            id: msg.id,
            result: { config: { model: 'gpt-5.4', model_reasoning_effort: 'high' } },
          }) + '\\n');
        } else if (msg.method === 'model/list') {
          process.stdout.write(JSON.stringify({
            id: msg.id,
            result: {
              data: [
                {
                  id: 'gpt-5.4',
                  displayName: 'GPT-5.4',
                  isDefault: true,
                  defaultReasoningEffort: 'low',
                  supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
                },
                { id: 'o4-mini', displayName: 'o4-mini' },
              ],
            },
          }) + '\\n');
        }
      });
      `,
    );
    const claudeBin = await makeStubScript(
      dir,
      'stub-claude.mjs',
      `
      import { createInterface } from 'node:readline';
      const rl = createInterface({ input: process.stdin });
      rl.on('line', line => {
        const msg = JSON.parse(line);
        if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
          process.stdout.write(JSON.stringify({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: msg.request_id,
              response: {
                models: [
                  {
                    value: 'claude-sonnet-4-6',
                    displayName: 'Sonnet 4.6',
                    isDefault: true,
                    supportedEffortLevels: ['low', 'medium', 'high'],
                  },
                  { value: 'claude-opus-4-6', displayName: 'Opus 4.6' },
                ],
              },
            },
          }) + '\\n');
        }
      });
      `,
    );
    const agyBin = await makeStubScript(
      dir,
      'stub-agy.mjs',
      `
      import { createInterface } from 'node:readline';
      const rl = createInterface({ input: process.stdin });
      rl.on('line', line => {
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\\n');
        } else if (msg.method === 'session/new') {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              sessionId: 'sess-1',
              configOptions: [
                {
                  id: 'model',
                  category: 'model',
                  currentValue: 'gemini-3-pro',
                  options: [
                    { value: 'gemini-3-pro', name: 'Gemini 3 Pro' },
                    { value: 'gemini-3-flash', name: 'Gemini 3 Flash' },
                  ],
                },
                {
                  id: 'thought_level',
                  category: 'thought_level',
                  currentValue: 'high',
                  options: [{ value: 'low' }, { value: 'high' }, { value: 'xhigh' }],
                },
              ],
            },
          }) + '\\n');
        }
      });
      `,
    );

    const [codex, claude, agy] = await Promise.all([
      probeExternalCliModels('codex', codexBin, process.env, 5000),
      probeExternalCliModels('claude', claudeBin, process.env, 5000),
      probeExternalCliModels('antigravity', agyBin, process.env, 5000),
    ]);

    expect(codex).toMatchObject({
      default_model: 'gpt-5.4',
      default_mode: 'auto-review',
      models: [
        { id: 'gpt-5.4', display_name: 'GPT-5.4', is_default: true, reasoning_efforts: ['low', 'high'], default_reasoning_effort: 'high' },
        { id: 'o4-mini' },
      ],
    });
    expect(codex?.available_modes?.map(m => m.id)).toEqual([
      'read-only',
      'on-request',
      'auto-review',
      'workspace-full-auto',
      'danger-full-access',
    ]);
    expect(claude).toMatchObject({
      default_model: 'claude-sonnet-4-6',
      default_mode: 'auto',
      models: [
        { id: 'claude-sonnet-4-6', display_name: 'Sonnet 4.6', is_default: true, reasoning_efforts: ['low', 'medium', 'high'] },
        { id: 'claude-opus-4-6', display_name: 'Opus 4.6' },
      ],
    });
    expect(claude?.available_modes?.map(m => m.id)).toEqual([
      'default',
      'acceptEdits',
      'auto',
      'bypassPermissions',
    ]);
    expect(agy).toEqual({
      default_model: 'gemini-3-pro',
      default_mode: null,
      models: [
        { id: 'gemini-3-pro', display_name: 'Gemini 3 Pro', is_default: true, reasoning_efforts: ['low', 'high', 'xhigh'], default_reasoning_effort: 'high' },
        { id: 'gemini-3-flash', display_name: 'Gemini 3 Flash', reasoning_efforts: ['low', 'high', 'xhigh'], default_reasoning_effort: 'high' },
      ],
    });
  });

  it('isolates per-CLI timeouts, deduplicates single-flight refresh, persists disk cache, and records passive observe()', async () => {
    const ownerRoot = await makeTempDir('nano-worker-cache-');
    const cfg = baseNodeConfig(ownerRoot);
    const probes: DesktopWorkerProbeItem[] = [
      { runtime: 'dsh', available: true, resolved_path: null, detail: 'ready' },
      { runtime: 'codex', available: true, resolved_path: '/bin/codex', detail: 'found' },
      { runtime: 'claude', available: true, resolved_path: '/bin/claude', detail: 'found' },
      { runtime: 'antigravity', available: true, resolved_path: '/bin/agy', detail: 'found' },
    ];
    let codexCalls = 0;
    const onChanged = vi.fn();
    const manager = new WorkerModelCatalogManager(
      () => ownerRoot,
      () => cfg,
      async () => probes,
      () => process.env,
      {
        probeCli: async runtime => {
          if (runtime === 'codex') {
            codexCalls += 1;
            await new Promise(r => setTimeout(r, 40));
            return { default_model: 'gpt-5.4', models: [{ id: 'gpt-5.4', is_default: true }] };
          }
          return null;
        },
        now: () => new Date('2026-12-01T00:00:00.000Z'),
      },
      onChanged,
    );

    const [first, second] = await Promise.all([manager.refresh(), manager.refresh()]);
    expect(codexCalls).toBe(1);
    expect(first).toEqual(second);
    expect(first.find(item => item.runtime === 'codex')).toMatchObject({
      model_probe_status: 'ready',
      default_model: 'gpt-5.4',
    });
    expect(first.find(item => item.runtime === 'claude')).toMatchObject({
      model_probe_status: 'unavailable',
      models: [],
    });

    const cachedFile = await readWorkerModelsCache(ownerRoot);
    expect(cachedFile.runtimes.codex?.default_model).toBe('gpt-5.4');
    expect(workerModelsCachePath(ownerRoot)).toBe(join(ownerRoot, 'worker-models-cache.json'));

    const changed = await manager.observe('antigravity', [{ id: 'gemini-3-pro', is_default: true }], 'gemini-3-pro');
    expect(changed).toBe(true);
    const afterObserve = await manager.snapshot();
    expect(afterObserve.find(item => item.runtime === 'antigravity')).toMatchObject({
      model_probe_status: 'ready',
      default_model: 'gemini-3-pro',
    });
  });

  it('enforces node subset, DSH registered models, single_thread rejection, and model deletion guard in NodeConfiguration', async () => {
    const dir = await makeTempDir('nano-node-cfg-');
    const configPath = join(dir, 'config.yaml');
    const cfgData = baseNodeConfig(dir);
    cfgData.gateway = { worker_runtimes: ['dsh', 'codex'], worker_runtime: 'dsh', environment: { NANO_OWNER_CONFIG_ROOT: dir } };
    await writeFile(configPath, JSON.stringify(cfgData, null, 2), 'utf8');

    const config = await NodeConfiguration.read(configPath);
    expect(config.enabledWorkerRuntimes()).toEqual(['dsh', 'codex']);

    const baseAgent = {
      agent_id: 'a-1',
      display_name: 'Dev',
      work_mode: 'global' as const,
      default_model: 'deepseek:deepseek-chat',
      workspace_root: join(dir, 'ws-1'),
    };
    await expect(
      config.resolve({ ...baseAgent, worker_policy: { allowed_runtimes: ['dsh', 'claude'], default_runtime: 'dsh' } }, true),
    ).rejects.toThrow(/not enabled on this node/i);

    await expect(
      config.resolve({ ...baseAgent, worker_policy: { allowed_runtimes: ['dsh'], default_runtime: 'dsh', runtime_models: { dsh: { default_model: 'deepseek:nonexistent' } } } }, true),
    ).rejects.toThrow(/not registered/i);

    await expect(
      config.resolve({ ...baseAgent, display_name: 'Single', work_mode: 'single_thread', worker_policy: { allowed_runtimes: ['dsh'], default_runtime: 'dsh' } }, true),
    ).rejects.toThrow(/SingleThread|single_thread/i);

    await expect(
      config.resolve({ ...baseAgent, worker_policy: { allowed_runtimes: ['dsh'], default_runtime: 'dsh', runtime_models: { dsh: { default_model: 'deepseek:deepseek-reasoner', reasoning_effort: 'ultra' } } } }, true),
    ).rejects.toThrow(/reasoning effort/i);

    const resolved = await config.resolve(
      {
        agent_id: 'a-1',
        display_name: 'Dev',
        work_mode: 'global',
        default_model: 'deepseek:deepseek-chat',
        workspace_root: join(dir, 'ws-1'),
        features: {
          intelligent_ui: false,
          task_graph: false,
          dreaming: false,
          cron_scheduling: false,
          heartbeat: false,
        },
        worker_policy: {
          allowed_runtimes: ['dsh', 'codex'],
          default_runtime: 'codex',
          runtime_models: {
            dsh: {
              default_model: 'deepseek:deepseek-reasoner',
              allowed_models: ['deepseek:deepseek-reasoner'],
              reasoning_effort: 'high',
            },
          },
        },
      },
      true,
    );
    const dormant = {allowed_runtimes:['claude' as const],default_runtime:'claude' as const};
    const direct = await config.resolve({...resolved,execution_mode:'native',worker_policy:dormant},true);
    expect(config.runtime(direct)).toMatchObject({executionMode:'native',workerPolicy:dormant});
    await expect(config.resolve({...direct,execution_mode:'super'},true)).rejects.toThrow(/not enabled on this node/i);
    expect(resolved.worker_policy?.default_runtime).toBe('codex');
    expect(resolved.worker_policy?.runtime_models?.dsh?.reasoning_effort).toBe('high');

    config.value.agents = [
      {
        agent_id: 'a-1',
        display_name: 'Dev',
        work_mode: 'global',
        default_model: 'deepseek:deepseek-chat',
        workspace_root: join(dir, 'ws-1'),
        skills_selection_mode: 'explicit_denylist',
        worker_policy: resolved.worker_policy,
      },
    ];
    expect(() =>
      config.assertModelUpdate(
        {
          default_model: 'deepseek:deepseek-chat',
          providers: [
            {
              name: 'deepseek',
              type: 'openai',
              base_url: 'https://api.deepseek.com/v1',
              api_key_env: 'DEEPSEEK_API_KEY',
              models: [{ name: 'deepseek:deepseek-chat', id: 'deepseek-chat', display_name: 'DeepSeek Chat' }],
            },
          ],
        },
        config.modelRevision,
      ),
    ).toThrow(/Change the model choices of these assistants first: Dev/);
  });
});

it.each(['auth', 'models'])('reaps a pending %s probe on Gateway shutdown', async phase => {
  const root = await makeTempDir('nano-stalled-probe-');
  const marker = join(root, 'pid');
  const executable = await makeStubScript(root, 'codex', `
    const fs = require('node:fs');
    if (process.argv[2] === 'login' && ${JSON.stringify(phase)} === 'models') process.exit(0);
    fs.writeFileSync(${JSON.stringify(marker)}, String(process.pid));
    setTimeout(() => process.exit(1), 30000);
  `);
  const controller = new AbortController();
  const manager = new WorkerModelCatalogManager(
    () => root, () => baseNodeConfig(root),
    async () => [{runtime:'codex', available:true, resolved_path:executable, detail:'found'}],
    () => process.env, {signal: controller.signal, timeoutMs:30000, authTimeoutMs:30000},
  );
  const pending = manager.refresh();
  try {
    // The models case starts two real processes before the shutdown under test.
    await expect.poll(() => readFile(marker, 'utf8').catch(() => ''), { timeout: 3000 }).not.toBe('');
  } finally {
    controller.abort();
  }
  await pending;
  const pid = Number(await readFile(marker, 'utf8'));
  await expect.poll(() => {
    try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
  }).toBe(true);
}, 5000);
