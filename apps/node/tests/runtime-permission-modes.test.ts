import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dump } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalAgentConfiguration } from '@nano/product-contracts';
import { NodeConfiguration, type NodeConfigurationFile } from '../src/configuration.js';
import { buildWorkerRuntimeCatalog, probeExternalCliModels } from '../src/worker-models.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function makeNodeConfig(ownerRoot: string, extraGateway?: NodeConfigurationFile['gateway']): Promise<NodeConfiguration> {
  const path = join(ownerRoot, 'config.yaml');
  const file: NodeConfigurationFile = {
    node: { node_id: 'node-1', node_name: 'Test Node', user_id: 'owner-1', workspace_base: join(ownerRoot, 'workspaces') },
    im_service: { url: 'http://127.0.0.1:18080', token: 'tok' },
    llm: {
      default_model: 'main-model',
      providers: [{ name: 'p1', base_url: 'http://127.0.0.1:9', api_key: 'k', models: [{ name: 'main-model', id: 'main-model' }] }],
    },
    gateway: {
      worker_runtimes: ['dsh', 'codex', 'claude', 'antigravity'],
      environment: { NANO_OWNER_CONFIG_ROOT: ownerRoot },
      ...extraGateway,
    },
    agents: [],
  };
  await writeFile(path, dump(file, { noRefs: true }), 'utf8');
  return NodeConfiguration.read(path);
}

async function makeStubScript(dir: string, filename: string, body: string): Promise<string> {
  const scriptPath = join(dir, filename);
  await writeFile(scriptPath, body, 'utf8');
  if (process.platform === 'win32') {
    const cmdPath = join(dir, `${filename}.cmd`);
    await writeFile(cmdPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, 'utf8');
    return cmdPath;
  }
  await writeFile(scriptPath, `#!/usr/bin/env node\n${body}`, 'utf8');
  await chmod(scriptPath, 0o755);
  return scriptPath;
}

describe('Node unified runtime permission modes (feat-1280)', () => {
  it('retains Antigravity available_modes and default_mode from ACP session/new', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-agy-modes-'));
    tempDirs.push(dir);
    const agyBin = await makeStubScript(
      dir,
      'stub-agy-modes.mjs',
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
              sessionId: 'sess-agy-1',
              modes: {
                currentModeId: 'auto',
                availableModes: [
                  { id: 'ask', name: 'Ask', description: 'Ask before running tools' },
                  { id: 'auto', name: 'Auto', description: 'Approve routine actions automatically' },
                  { id: 'turbo', name: 'Turbo', description: 'Run without asking' },
                ],
              },
              configOptions: [
                { id: 'model', category: 'model', currentValue: 'gemini-3-pro', options: [{ value: 'gemini-3-pro', name: 'Gemini 3 Pro' }] },
              ],
            },
          }) + '\\n');
        }
      });
      `,
    );

    const probed = await probeExternalCliModels('antigravity', agyBin, process.env, 8_000);
    expect(probed?.default_mode).toBe('auto');
    expect(probed?.available_modes).toEqual([
      { id: 'ask', name: 'Ask', description: 'Ask before running tools', risk_tier: 'conservative' },
      { id: 'auto', name: 'Auto', description: 'Approve routine actions automatically', risk_tier: 'balanced' },
      { id: 'turbo', name: 'Turbo', description: 'Run without asking', risk_tier: 'elevated' },
    ]);
  });

  it('persists gateway.runtime_default_modes, propagates to inheriting DSH agents, and preserves legacy approval_mode="cc" compat', async () => {
    const ownerRoot = await mkdtemp(join(tmpdir(), 'nano-node-modes-'));
    tempDirs.push(ownerRoot);
    const config = await makeNodeConfig(ownerRoot);

    // Build catalog before override -> DSH default is 'smart', Codex default is 'auto-review', Claude default is 'acceptEdits'.
    const baseCatalog = buildWorkerRuntimeCatalog(
      config.value,
      [
        { runtime: 'dsh', available: true, resolved_path: null, detail: 'ready' },
        { runtime: 'codex', available: true, resolved_path: '/bin/codex', detail: 'found' },
        { runtime: 'claude', available: true, resolved_path: '/bin/claude', detail: 'found' },
        { runtime: 'antigravity', available: true, resolved_path: '/bin/agy', detail: 'found' },
      ],
      { version: 1, runtimes: {} },
    );
    expect(baseCatalog.find(i => i.runtime === 'dsh')?.default_mode).toBe('smart');
    expect(baseCatalog.find(i => i.runtime === 'dsh')?.available_modes?.map(m => m.id)).toEqual(['ask', 'smart', 'full-auto']);
    expect(baseCatalog.find(i => i.runtime === 'codex')?.default_mode).toBe('auto-review');
    expect(baseCatalog.find(i => i.runtime === 'claude')?.default_mode).toBe('auto');

    // Invalid DSH default mode is rejected.
    await expect(
      config.persistRuntimeSettings({ runtime_default_modes: { dsh: 'turbo' } }, baseCatalog),
    ).rejects.toMatchObject({ error_code: 'invalid_runtime_mode' });

    // Valid node default override persists cleanly.
    const saved = await config.persistRuntimeSettings(
      { runtime_default_modes: { dsh: 'full-auto', codex: 'workspace-full-auto' } },
      baseCatalog,
    );
    expect(saved.runtimeDefaultModesChanged).toBe(true);
    expect(saved.changedDefaultModeRuntimes).toEqual(['dsh', 'codex']);
    expect(config.runtimeDefaultModes()).toEqual({ dsh: 'full-auto', codex: 'workspace-full-auto' });

    const ws = join(ownerRoot, 'workspaces', 'a1');
    // Inheriting DSH agent (runtime_mode: null, approval_mode: null) gets node default 'full-auto'.
    const inheriting = config.runtime(canonicalAgentConfiguration({ agent_id: 'a1', workspace_root: ws }));
    expect(inheriting.approval?.enabled).toBe(true);
    expect(inheriting.approval?.localFullAuto).toBe(true);

    // Explicit agent runtime_mode='ask' overrides node default 'full-auto'.
    const explicitAsk = config.runtime(canonicalAgentConfiguration({ agent_id: 'a2', workspace_root: ws, runtime_mode: 'ask' }));
    expect(explicitAsk.approval?.enabled).toBe(false);
    expect(explicitAsk.approval?.localFullAuto).toBe(false);

    // Legacy approval_mode='cc' with runtime_mode=null stays compatible and is NOT overridden by node default.
    const legacyCc = config.runtime(canonicalAgentConfiguration({ agent_id: 'a3', workspace_root: ws, approval_mode: 'cc', runtime_mode: null }));
    expect(legacyCc.approval?.rules).toBe('cc');
    expect(legacyCc.approval?.localFullAuto).toBe(false);

    // Pre-existing legacy approval_mode='codex' with runtime_mode=null inherits node default (G1-C1).
    const legacyCodex = config.runtime(canonicalAgentConfiguration({ agent_id: 'a4', workspace_root: ws, approval_mode: 'codex', runtime_mode: null }));
    expect(legacyCodex.approval?.localFullAuto).toBe(true);

    // Probed custom ACP reporting available_modes: [] rejects arbitrary non-null runtime_mode (G1-W3a).
    const emptyAcpCatalog = [
      ...baseCatalog,
      {
        runtime: 'acp:empty' as const,
        source: 'custom_acp' as const,
        enabled: true,
        available: true,
        ready_for_main: true,
        detail: 'ready',
        resolved_path: '/bin/node',
        model_probe_status: 'ready' as const,
        default_model: null,
        models: [],
        available_modes: [],
        default_mode: null,
        checked_at: null,
      },
    ];
    await expect(
      config.persistRuntimeSettings({ runtime_default_modes: { 'acp:empty': 'turbo' } }, emptyAcpCatalog),
    ).rejects.toMatchObject({ error_code: 'unsupported_runtime_mode' });
  });
});
