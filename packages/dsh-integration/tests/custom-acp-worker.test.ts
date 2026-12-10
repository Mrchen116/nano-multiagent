import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openCliWorker, type CliEndState, type CliWorkerOptions, type CliWorkerPermissionRequest } from '../src/local-workers/drivers.js';
import { formatWorkerRuntimesContext, resolveWorkerDispatch } from '../src/local-workers/policy.js';
import { identifyHostedAcpTool } from '../src/local-workers/worker-permissions.js';
import { isProtectedCredentialTarget } from '../src/credentials/guard.js';
import { SecretRedactionRegistry } from '../src/credentials/redaction.js';
import { buildSafeWindowsBatchSpawn } from '../src/local-workers/worker-executable.js';
import type { AgentConfiguration, ResolvedAcpWorkerLaunchConfig, WorkerRuntimeCatalogItem } from '@nano/product-contracts';

const FIXTURE = resolve(fileURLToPath(new URL('./fixtures/fake-acp-v1-worker.mjs', import.meta.url)));

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const dummyMcp = { command: process.execPath, args: ['-e', ''], env: {} };

async function runTurn(
  options: Omit<CliWorkerOptions, 'onEnd' | 'onReport' | 'onDetail' | 'mcp'>,
  prompt: string,
): Promise<{ sessionId?: string; end: { state: CliEndState; text: string } }> {
  let resolveEnd!: (end: { state: CliEndState; text: string }) => void;
  const endPromise = new Promise<{ state: CliEndState; text: string }>((r) => {
    resolveEnd = r;
  });
  const worker = await openCliWorker({
    ...options,
    mcp: dummyMcp,
    onReport: () => {},
    onDetail: () => {},
    onEnd: (_turnId, state, text) => resolveEnd({ state, text: text ?? '' }),
  });
  try {
    await worker.send(prompt, 'turn-1');
    const end = await endPromise;
    return { sessionId: worker.sessionId, end };
  } finally {
    await worker.close();
  }
}

describe('custom ACP v1 worker driver, permissions, redaction, and context', () => {
  it('runs a custom acp:<slug> worker without requiring auto mode, tolerates stdout banner, and supports session/resume', async () => {
    const cwd = await makeTempDir('nano-custom-acp-');
    const acpLaunch: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:local-demo',
      display_name: 'Local Demo ACP',
      command: process.execPath,
      args: [FIXTURE, '--banner', '--no-models'],
      env: {},
    };

    const first = await runTurn(
      { runtime: 'acp:local-demo', cwd, acpLaunch },
      'say hello',
    );
    expect(first.end.state).toBe('completed');
    expect(first.end.text).toContain('ACP_OK');
    expect(first.end.text).toContain('mode=default');
    expect(first.end.text).toContain('model=default');
    expect(first.sessionId).toMatch(/^fake-acp-sess-/);

    // Resume supported session via session/resume
    const resumed = await runTurn(
      { runtime: 'acp:local-demo', cwd, acpLaunch, sessionId: first.sessionId },
      'follow up',
    );
    expect(resumed.end.state).toBe('completed');
    expect(resumed.end.text).toContain(`session=${first.sessionId}`);
  });

  it('applies explicit configured mode and fails clearly when explicit mode is unsupported', async () => {
    const cwd = await makeTempDir('nano-custom-acp-mode-');
    const valid = await runTurn(
      {
        runtime: 'acp:moded',
        cwd,
        acpLaunch: {
          id: 'acp:moded',
          display_name: 'Moded ACP',
          command: process.execPath,
          args: [FIXTURE, '--modes=plan,code'],
          mode: 'code',
          env: {},
        },
      },
      'check mode',
    );
    expect(valid.end.state).toBe('completed');
    expect(valid.end.text).toContain('mode=code');

    await expect(
      runTurn(
        {
          runtime: 'acp:moded',
          cwd,
          acpLaunch: {
            id: 'acp:moded',
            display_name: 'Moded ACP',
            command: process.execPath,
            args: [FIXTURE, '--modes=plan,code'],
            mode: 'yolo',
            env: {},
          },
        },
        'check invalid mode',
      ),
    ).rejects.toThrow(/Unsupported mode|yolo/i);
  });

  it('refuses resume cleanly without silent session/new fallback when target ACP worker lacks resume capability', async () => {
    const cwd = await makeTempDir('nano-custom-acp-noresume-');
    await expect(
      runTurn(
        {
          runtime: 'acp:noresume',
          cwd,
          acpLaunch: {
            id: 'acp:noresume',
            display_name: 'No Resume ACP',
            command: process.execPath,
            args: [FIXTURE, '--no-resume'],
            env: {},
          },
          sessionId: 'fake-acp-sess-99',
        },
        'resume attempt',
      ),
    ).rejects.toThrow(/session\/resume|resume/i);
  });

  it('auto-allows generic hosted MCP naming variants while routing ordinary tools through onPermission', async () => {
    const hosted = [{ server: 'nano-parent', tools: ['send_message'] }];
    expect(
      identifyHostedAcpTool(hosted, ['mcp__nano-parent__send_message'], [], undefined, {}, {
        allowGenericMcpNaming: true,
      }),
    ).toBe('bound');
    expect(
      identifyHostedAcpTool(hosted, [], ['nano-parent:send_message'], undefined, {}, {
        allowGenericMcpNaming: true,
      }),
    ).toBe('bound');
    expect(
      identifyHostedAcpTool(hosted, ['other_server__send_message'], [], undefined, {}, {
        allowGenericMcpNaming: true,
      }),
    ).toBe('ordinary');

    const cwd = await makeTempDir('nano-custom-acp-perm-');
    const reviewed: Array<{ name: string; input: unknown }> = [];
    const res = await runTurn(
      {
        runtime: 'acp:perm-demo',
        cwd,
        acpLaunch: {
          id: 'acp:perm-demo',
          display_name: 'Perm ACP',
          command: process.execPath,
          args: [FIXTURE, '--hosted-mcp-tool=mcp__nano-parent__send_message', '--require-permission'],
          env: {},
        },
        onPermission: async (request) => {
          reviewed.push({ name: request.name, input: request.input });
          return { allow: true, reason: 'approved in test' };
        },
      },
      'run check',
    );
    expect(reviewed).toHaveLength(1);
    expect(reviewed[0]?.name).toBe('bash');
    expect(res.end.text).toContain('hosted_perm=allow_once');
    expect(res.end.text).toContain('perm=allow_once');
  });

  it('redacts per-worker secrets across output without mutating unrelated Agent text', async () => {
    const secretValue = 'NANO_CUSTOM_ACP_SECRET_987654321';
    const workerRedactor = new SecretRedactionRegistry();
    workerRedactor.registerValues([secretValue]);
    const unrelatedRedactor = new SecretRedactionRegistry();

    const cwd = await makeTempDir('nano-custom-acp-redact-');
    const res = await runTurn(
      {
        runtime: 'acp:secret-demo',
        cwd,
        acpLaunch: {
          id: 'acp:secret-demo',
          display_name: 'Secret ACP',
          command: process.execPath,
          args: [FIXTURE, '--echo-env=MY_CUSTOM_ACP_KEY'],
          env: { MY_CUSTOM_ACP_KEY: secretValue },
        },
        redact: (text) => workerRedactor.redactText(text),
      },
      'echo secret',
    );
    expect(res.end.text).not.toContain(secretValue);
    expect(res.end.text).toContain('[redacted]');
    expect(unrelatedRedactor.redactText(`unrelated ${secretValue}`)).toContain(secretValue);
  });

  it('blocks access to acp-worker-secrets.json in Layer 1 credential guard', () => {
    const ownerRoot = '/tmp/fake-nano-owner';
    const secretsPath = join(ownerRoot, 'acp-worker-secrets.json');
    expect(isProtectedCredentialTarget(secretsPath, ownerRoot, { acpWorkerSecretsPath: secretsPath })).toBeTruthy();
    expect(isProtectedCredentialTarget(join(ownerRoot, 'acp-worker-secrets.json.tmp'), ownerRoot, { acpWorkerSecretsPath: secretsPath })).toBeTruthy();
    expect(isProtectedCredentialTarget(ownerRoot, ownerRoot, { acpWorkerSecretsPath: secretsPath }, true)).toBeTruthy();
    expect(isProtectedCredentialTarget('/some/other/dir/ordinary-notes.json', '/some/other/dir', { acpWorkerSecretsPath: secretsPath })).toBeUndefined();
  });

  it('emits runtime-context for a single custom ACP runtime and surfaces redacted unavailable detail', () => {
    const baseAgent = {
      agentId: 'agent-1',
      workspace: '/tmp/ws',
      mode: 'global',
      revision: 'rev-1',
      provider: 'mock',
      model: 'primary',
      workerRuntimes: ['acp:opencode'],
      workerPolicy: {
        allowed_runtimes: ['acp:opencode'],
        default_runtime: 'acp:opencode',
      },
    } as unknown as AgentConfiguration;

    const readyCatalog: WorkerRuntimeCatalogItem[] = [
      {
        runtime: 'acp:opencode',
        display_name: 'OpenCode',
        source: 'custom_acp',
        enabled: true,
        available: true,
        resolved_path: '/usr/local/bin/opencode',
        detail: '已检测到 · /usr/local/bin/opencode',
        model_probe_status: 'unavailable',
        default_model: null,
        models: [],
        checked_at: null,
      },
    ];
    const readyText = formatWorkerRuntimesContext(baseAgent, readyCatalog, []);
    expect(readyText).toBeDefined();
    expect(readyText).toContain('acp:opencode (OpenCode)');

    const brokenAgent = {
      ...baseAgent,
      workerRuntimes: ['acp:broken'],
      workerPolicy: {
        allowed_runtimes: ['acp:broken'],
        default_runtime: 'acp:broken',
      },
    } as unknown as AgentConfiguration;
    const brokenCatalog: WorkerRuntimeCatalogItem[] = [
      {
        runtime: 'acp:broken',
        display_name: 'Broken ACP',
        source: 'custom_acp',
        enabled: true,
        available: false,
        resolved_path: '/usr/local/bin/broken',
        detail: '引擎尚未完成登录认证，请先在节点终端完成登录后再刷新',
        model_probe_status: 'unavailable',
        default_model: null,
        models: [],
        checked_at: null,
      },
    ];
    const unavailableText = formatWorkerRuntimesContext(brokenAgent, brokenCatalog, []);
    expect(unavailableText).toBeDefined();
    expect(unavailableText).toContain('acp:broken (Broken ACP)');
    expect(unavailableText).toContain('引擎尚未完成登录认证');
  });

  it('redacts custom ACP secrets in permission review payloads and hints acp:<slug> on unknown runtime', async () => {
    const secretValue = 'NANO_PERM_SECRET_REDACT_774411';
    const redactor = new SecretRedactionRegistry();
    redactor.registerValues([secretValue]);

    const cwd = await makeTempDir('nano-custom-acp-perm-redact-');
    const captured: unknown[] = [];
    const res = await runTurn(
      {
        runtime: 'acp:perm-secret',
        cwd,
        acpLaunch: {
          id: 'acp:perm-secret',
          display_name: 'Perm Secret ACP',
          command: process.execPath,
          args: [FIXTURE, '--require-permission', '--echo-env=PERM_SECRET_KEY'],
          env: { PERM_SECRET_KEY: secretValue },
        },
        redact: (text) => redactor.redactText(text),
        onPermission: async (action) => {
          const safe = {
            ...action,
            input: redactor.redactJson(action.input).value,
            summary: redactor.redactJson(action.summary).value,
          };
          captured.push(safe);
          return { allow: true, reason: 'ok' };
        },
      },
      'run',
    );
    expect(res.end.state).toBe('completed');
    expect(captured).toHaveLength(1);
    const serialized = JSON.stringify(captured[0]);
    expect(serialized).not.toContain(secretValue);
    expect(serialized).toContain('[redacted]');

    const baseAgent = {
      agentId: 'agent-1',
      workspace: '/tmp/ws',
      mode: 'global',
      revision: 'rev-1',
      provider: 'mock',
      model: 'primary',
      workerRuntimes: ['dsh', 'acp:perm-secret'],
    } as unknown as AgentConfiguration;
    const rejected = resolveWorkerDispatch(baseAgent, [], [], { runtime: 'Local ACP Demo' });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.message).toContain('acp:<slug>');
    }
  });

  it('builds safe non-shell Windows batch spawn and rejects unsafe batch quoting characters', () => {
    const safe = buildSafeWindowsBatchSpawn('C:\\Tools\\agent.cmd', ['acp', '--flag', 'hello world'], { PATH: 'C:\\Tools' }, 'C:\\Windows');
    expect(safe.command).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(safe.windowsVerbatimArguments).toBe(true);
    expect(safe.env.NANO_CLI_COMMAND).toContain('"C:\\Tools\\agent.cmd"');
    expect(() => buildSafeWindowsBatchSpawn('C:\\Tools\\agent.cmd', ['bad"arg'], {})).toThrow(/Invalid Windows batch worker argument/);
  });
});
