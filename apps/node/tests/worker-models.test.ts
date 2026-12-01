import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
import { refreshLocalNodeWorkers, updateLocalNodeConfig } from '../src/local-admin.js';
import { LocalNodeBridge } from '../src/local-bridge.js';
import { atomicPrivate, processBirth } from '../src/lifecycle.js';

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
  const filePath = join(dir, name);
  await writeFile(filePath, `#!/usr/bin/env node\n${scriptBody}\n`, 'utf8');
  await chmod(filePath, 0o755);
  return filePath;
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
            { name: 'deepseek:deepseek-reasoner', id: 'deepseek-reasoner', display_name: 'DeepSeek Reasoner' },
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
      'stub-codex',
      `
      import { createInterface } from 'node:readline';
      const rl = createInterface({ input: process.stdin });
      rl.on('line', line => {
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\\n');
        } else if (msg.method === 'model/list') {
          process.stdout.write(JSON.stringify({
            id: msg.id,
            result: {
              data: [
                { id: 'gpt-5.4', displayName: 'GPT-5.4', isDefault: true },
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
      'stub-claude',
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
                  { value: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6', isDefault: true },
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
      'stub-agy',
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
              ],
            },
          }) + '\\n');
        }
      });
      `,
    );

    const [codex, claude, agy] = await Promise.all([
      probeExternalCliModels('codex', codexBin, process.env, 3000),
      probeExternalCliModels('claude', claudeBin, process.env, 3000),
      probeExternalCliModels('antigravity', agyBin, process.env, 3000),
    ]);

    expect(codex).toEqual({
      default_model: 'gpt-5.4',
      models: [
        { id: 'gpt-5.4', display_name: 'GPT-5.4', is_default: true },
        { id: 'o4-mini' },
      ],
    });
    expect(claude).toEqual({
      default_model: 'claude-sonnet-4-6',
      models: [
        { id: 'claude-sonnet-4-6', display_name: 'Sonnet 4.6', is_default: true },
        { id: 'claude-opus-4-6', display_name: 'Opus 4.6' },
      ],
    });
    expect(agy).toEqual({
      default_model: 'gemini-3-pro',
      models: [
        { id: 'gemini-3-pro', display_name: 'Gemini 3 Pro', is_default: true },
        { id: 'gemini-3-flash', display_name: 'Gemini 3 Flash' },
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

    await expect(
      config.resolve(
        {
          agent_id: 'a-1',
          display_name: 'Dev',
          work_mode: 'global',
          default_model: 'deepseek:deepseek-chat',
          workspace_root: join(dir, 'ws-1'),
          worker_policy: {
            allowed_runtimes: ['dsh', 'claude'],
            default_runtime: 'dsh',
          },
        },
        true,
      ),
    ).rejects.toThrow(/not enabled on this node/i);

    await expect(
      config.resolve(
        {
          agent_id: 'a-1',
          display_name: 'Dev',
          work_mode: 'global',
          default_model: 'deepseek:deepseek-chat',
          workspace_root: join(dir, 'ws-1'),
          worker_policy: {
            allowed_runtimes: ['dsh'],
            default_runtime: 'dsh',
            runtime_models: {
              dsh: { default_model: 'deepseek:nonexistent' },
            },
          },
        },
        true,
      ),
    ).rejects.toThrow(/not registered/i);

    await expect(
      config.resolve(
        {
          agent_id: 'a-1',
          display_name: 'Single',
          work_mode: 'single_thread',
          default_model: 'deepseek:deepseek-chat',
          workspace_root: join(dir, 'ws-1'),
          worker_policy: {
            allowed_runtimes: ['dsh'],
            default_runtime: 'dsh',
          },
        },
        true,
      ),
    ).rejects.toThrow(/SingleThread|single_thread/i);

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
            },
          },
        },
      },
      true,
    );
    expect(resolved.worker_policy?.default_runtime).toBe('codex');

    config.value.agents = [
      {
        agent_id: 'a-1',
        display_name: 'Dev',
        work_mode: 'global',
        default_model: 'deepseek:deepseek-chat',
        workspace_root: join(dir, 'ws-1'),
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

  it('delegates refreshLocalNodeWorkers to live local-bridge when running, falls back when stopped, and rejects empty worker_runtimes save', async () => {
    const dir = await makeTempDir('nano-local-admin-');
    const configPath = join(dir, 'config.yaml');
    await writeFile(configPath, JSON.stringify(baseNodeConfig(dir), null, 2), 'utf8');

    const stoppedRes = await refreshLocalNodeWorkers({
      origin: 'http://127.0.0.1:8011',
      ownerId: 'owner-1',
      configPath,
      proberDeps: {
        probeCli: async () => ({ default_model: 'gpt-5.4', models: [{ id: 'gpt-5.4', is_default: true }] }),
      },
    });
    expect(stoppedRes.delegated_to_daemon).toBe(false);
    expect(stoppedRes.worker_runtimes.length).toBe(4);

    // Record current process as live gateway and open LocalNodeBridge
    const birth = await processBirth(process.pid);
    await atomicPrivate(join(dir, '.gateway-state.json'), {
      pid: process.pid,
      process_start: birth ?? 'test-birth',
      config_path: configPath,
      ready: true,
    });
    const bridgeRefresh = vi.fn(async () => stoppedRes.worker_runtimes);
    const bridge = new LocalNodeBridge({
      configPath,
      nodeId: 'node-1',
      ownerId: () => 'owner-1',
      nodeEpoch: () => 1,
      ready: () => true,
      connected: () => true,
      bindings: () => [],
      refreshWorkers: bridgeRefresh,
      runtime: { request: async () => ({}) },
    });
    await bridge.start();
    try {
      const liveRes = await refreshLocalNodeWorkers({
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        configPath,
      });
      expect(liveRes.delegated_to_daemon).toBe(true);
      expect(bridgeRefresh).toHaveBeenCalledTimes(1);
    } finally {
      await bridge.close();
    }

    await expect(
      updateLocalNodeConfig(
        {
          origin: 'http://127.0.0.1:8011',
          ownerId: 'owner-1',
          configPath,
          update: {
            worker_runtimes: [],
            proxy: { enabled: false, url: '', no_proxy: '' },
            tool_approval_model: null,
            environment: [],
          },
        },
      ),
    ).rejects.toThrow(/non-empty/i);
  });
});
