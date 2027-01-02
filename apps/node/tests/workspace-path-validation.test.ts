import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  canonicalAgentConfiguration,
  isAbsoluteWorkspacePath,
  isPosixAbsoluteWorkspacePath,
  isWindowsAbsoluteWorkspacePath,
  workspacePathPlatformForRuntime,
} from '@nano/product-contracts';
import { NodeConfiguration } from '../src/configuration.js';
import { CapabilityRequests } from '../src/capability-requests.js';
import { createNodeCommands } from '../src/node-command-handlers.js';

describe('shared workspace absolute path validator', () => {
  it('accepts valid Windows drive-letter and UNC absolute paths', () => {
    for (const valid of [
      'C:\\reports',
      'C:/reports',
      'C:\\',
      'd:\\team\\project-a',
      '\\\\fileserver\\team\\reports',
      '\\\\fileserver\\team',
      '\\\\fileserver\\Shared Docs\\reports',
    ]) {
      expect(isWindowsAbsoluteWorkspacePath(valid), valid).toBe(true);
      expect(isAbsoluteWorkspacePath(valid, 'win32'), valid).toBe(true);
      expect(isAbsoluteWorkspacePath(valid, 'any'), valid).toBe(true);
      expect(isAbsoluteWorkspacePath(valid, 'posix'), valid).toBe(false);
    }
  });

  it('accepts valid POSIX absolute paths', () => {
    for (const valid of ['/var/data', '/Users/me/proj', '/']) {
      expect(isPosixAbsoluteWorkspacePath(valid), valid).toBe(true);
      expect(isAbsoluteWorkspacePath(valid, 'posix'), valid).toBe(true);
      expect(isAbsoluteWorkspacePath(valid, 'any'), valid).toBe(true);
      expect(isAbsoluteWorkspacePath(valid, 'win32'), valid).toBe(false);
    }
  });

  it('rejects drive-relative, root-relative, relative, tilde, malformed UNC, empty, and NUL paths', () => {
    for (const invalid of [
      'C:reports',
      'C:',
      '\\reports',
      'reports',
      './reports',
      '../reports',
      '~/reports',
      '~',
      '\\\\fileserver',
      '\\\\fileserver\\',
      '\\\\',
      '\\\\   \\share',
      '\\\\fileserver\\   \\dir',
      '',
      '   ',
      '/var/data\0bad',
      'C:\\reports\0bad',
    ]) {
      expect(isWindowsAbsoluteWorkspacePath(invalid), `win32:${invalid}`).toBe(false);
      expect(isPosixAbsoluteWorkspacePath(invalid), `posix:${invalid}`).toBe(false);
      expect(isAbsoluteWorkspacePath(invalid, 'any'), `any:${invalid}`).toBe(false);
    }
  });

  it('maps runtime platform string to authoritative workspace path platform', () => {
    expect(workspacePathPlatformForRuntime('win32')).toBe('win32');
    expect(workspacePathPlatformForRuntime('darwin')).toBe('posix');
    expect(workspacePathPlatformForRuntime('linux')).toBe('posix');
  });
});

async function createConfigFixture() {
  const home = await mkdtemp(join(tmpdir(), 'nano-ws-path-'));
  const configPath = join(home, 'config.yaml');
  const existingGlobalWs = join(home, 'global-ws');
  await writeFile(
    configPath,
    JSON.stringify({
      node: { node_id: 'node-1', user_id: 'owner-1', workspace_base: join(home, 'workspaces') },
      gateway: { environment: { NANO_OWNER_CONFIG_ROOT: join(home, 'owner') } },
      agents: [
        {
          agent_id: 'existing-global',
          work_mode: 'global',
          workspace_root: existingGlobalWs,
          skills: [],
          skills_selection_mode: 'explicit_denylist',
          features: { intelligent_ui: false, task_graph: false, dreaming: false },
        },
      ],
      llm: { default_model: 'test', providers: [{ name: 'test', models: [{ name: 'test' }] }] },
    }),
  );
  const config = await NodeConfiguration.read(configPath);
  return { home, config, existingGlobalWs };
}

describe('NodeConfiguration.resolve() authoritative workspace path validation', () => {
  it('rejects drive-relative, relative, root-relative, and tilde paths with workspace_path_invalid and creates zero directories', async () => {
    const { home, config } = await createConfigFixture();
    const scratchCwd = join(home, 'cwd-probe');
    const prevCwd = process.cwd();
    await (await import('node:fs/promises')).mkdir(scratchCwd, { recursive: true });
    process.chdir(scratchCwd);
    try {
      const invalidPaths = [
        'C:reports',
        '\\reports',
        'reports',
        './reports',
        '../reports',
        '~/reports',
        ...(process.platform === 'win32'
          ? ['/reports', '/var/data']
          : ['C:\\reports', 'C:/reports', '\\\\fileserver\\team\\reports']),
      ];

      for (const badPath of invalidPaths) {
        await expect(
          config.resolve(
            canonicalAgentConfiguration({
              agent_id: 'bad-agent',
              workspace_root: badPath,
              features: { intelligent_ui: false, task_graph: false, dreaming: false },
            }),
            true,
          ),
        ).rejects.toMatchObject({ error_code: 'workspace_path_invalid' });
      }

      expect(await readdir(scratchCwd)).toEqual([]);
      expect(await readdir(join(home, 'workspaces')).catch(() => [])).toEqual([]);
    } finally {
      process.chdir(prevCwd);
      await rm(home, { recursive: true, force: true });
    }
  });

  it('rejects invalid relative workspace before Global immutable comparison and preserves Global immutability for valid absolute paths', async () => {
    const { home, config } = await createConfigFixture();
    try {
      await expect(
        config.resolve(
          canonicalAgentConfiguration({
            agent_id: 'existing-global',
            work_mode: 'global',
            workspace_root: 'C:reports',
            features: { intelligent_ui: false, task_graph: false, dreaming: false },
          }),
          false,
        ),
      ).rejects.toMatchObject({ error_code: 'workspace_path_invalid' });

      const otherValidAbsolute = join(home, 'other-global-ws');
      await expect(
        config.resolve(
          canonicalAgentConfiguration({
            agent_id: 'existing-global',
            work_mode: 'global',
            workspace_root: otherValidAbsolute,
            features: { intelligent_ui: false, task_graph: false, dreaming: false },
          }),
          false,
        ),
      ).rejects.toThrow(/Global Agent workspace is immutable/);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('CapabilityRequests and node.approval.resolve workspace validation', () => {
  it('rejects relative workspace_root in preview and catalog without creating directories or inspecting', async () => {
    const { home, config } = await createConfigFixture();
    const scratchCwd = join(home, 'cap-cwd');
    const prevCwd = process.cwd();
    await (await import('node:fs/promises')).mkdir(scratchCwd, { recursive: true });
    process.chdir(scratchCwd);
    try {
      const inspectMock = vi.fn();
      const requests = new CapabilityRequests({
        configuration: config,
        inspector: { inspect: inspectMock } as never,
        packageManager: {} as never,
      });

      const replies: unknown[] = [];
      await requests.preview(
        {
          features: {},
          tool_ids: [],
          skill_ids: [],
          skills_selection_mode: 'explicit_denylist',
          scenario: 'direct',
          workspace_root: 'C:reports',
        },
        { requestId: 'req-preview-1' },
        async (reply) => {
          replies.push(reply);
        },
      );
      expect(replies[0]).toMatchObject({
        error_code: 'workspace_path_invalid',
        error: { code: 'workspace_path_invalid' },
      });

      const catalogReplies: unknown[] = [];
      await requests.catalog(
        { workspace_root: 'reports' },
        { requestId: 'req-catalog-1' },
        async (reply) => {
          catalogReplies.push(reply);
        },
      );
      expect(catalogReplies[0]).toMatchObject({ error_code: 'workspace_path_invalid' });
      expect(inspectMock).not.toHaveBeenCalled();
      expect(await readdir(scratchCwd)).toEqual([]);
    } finally {
      process.chdir(prevCwd);
      await rm(home, { recursive: true, force: true });
    }
  });

  it('rejects non-absolute workspace_root in node.approval.resolve handler', async () => {
    const { home, config } = await createConfigFixture();
    try {
      const inheritedSpy = vi.spyOn(config, 'inheritedApproval');
      const sentReplies: { type: string; result: Record<string, unknown> }[] = [];
      const dispatch = createNodeCommands({
        configPath: join(home, 'config.yaml'),
        configuration: config,
        agents: [],
        runtime: {} as never,
        relay: {
          clockSkewMs: 0,
          request: async (type: string, result: Record<string, unknown>) => {
            sentReplies.push({ type, result });
          },
        } as never,
        signatures: {} as never,
        threadTitles: {} as never,
        verification: {} as never,
        operations: {} as never,
        workers: {
          capabilityRequests: {} as never,
          publishCatalogChange: vi.fn(),
          refreshWorkerCatalogAndBroadcast: vi.fn(),
          applyNodeRuntimeSettings: vi.fn(),
          probeNodeAcpWorker: vi.fn(),
          applyNodeAcpWorkerUpsert: vi.fn(),
          applyNodeAcpWorkerDelete: vi.fn(),
        } as never,
        recoverAssistant: vi.fn(),
        heartbeat: { busyFor: () => false } as never,
        paRuntime: { tasks: {}, proactive: { busyFor: () => false } } as never,
        scheduleDeletions: {} as never,
        modelSetup: {} as never,
        wechatLogin: {} as never,
        history: {} as never,
        inbox: {} as never,
        managedEventSources: {} as never,
        channelKey: {} as never,
        reportError: vi.fn(),
      });

      await dispatch('node.approval.resolve', { request_id: 'req-1', workspace_root: 'C:reports' });
      expect(sentReplies[0]?.result).toMatchObject({ error_code: 'workspace_path_invalid' });
      expect(inheritedSpy).not.toHaveBeenCalled();

      await dispatch('node.approval.resolve', { request_id: 'req-2', workspace_root: join(home, 'global-ws') });
      expect(sentReplies[1]?.result).toHaveProperty('inherited_approval_rules');
      expect(inheritedSpy).toHaveBeenCalledTimes(1);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
