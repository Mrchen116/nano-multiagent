import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isProtectedCredentialTarget } from '../src/credentials/guard.js';
import { SecretRedactionRegistry } from '../src/credentials/redaction.js';
import {
  assertCliInvocationMatchesBinding,
  assertSafeCliBinding,
  assertTargetBindingAndMountSpec,
} from '../src/credentials/target-binding.js';
import { runControlledCli } from '../src/credentials/cli-runner.js';
import { dynamicMcpSchema, externalCredentialSchema } from '../src/credentials/tools.js';

describe('DSH Credentials: target binding, controlled CLI runner, Layer 1 file guard, and ecosystem schemas', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()!();
    }
  });

  it('rejects bare shells/interpreters, origin mismatches, and path traversal in target_binding', () => {
    expect(() =>
      assertSafeCliBinding({ kind: 'cli', command: 'bash', delivery: 'env', env_names: ['TOKEN'] }),
    ).toThrow(/bare shell\/interpreter/i);
    expect(() =>
      assertSafeCliBinding({ kind: 'cli', command: 'node', delivery: 'env', env_names: ['TOKEN'] }),
    ).toThrow(/bare shell\/interpreter/i);
    expect(() =>
      assertSafeCliBinding({
        kind: 'cli',
        command: 'node',
        args_prefix: ['-e', 'console.log(process.env.TOKEN)'],
        delivery: 'env',
        env_names: ['TOKEN'],
      }),
    ).toThrow(/inline-execution/i);
    expect(() =>
      assertSafeCliBinding({
        kind: 'cli',
        command: '/usr/bin/python3',
        args_prefix: ['-c', 'print(1)'],
        delivery: 'env',
        env_names: ['TOKEN'],
      }),
    ).toThrow(/inline-execution/i);

    const safeCtripBinding = {
      kind: 'cli' as const,
      command: 'node',
      args_prefix: ['/opt/skills/nano-pa-ecosystem/scripts/ctrip-query.mjs'],
      delivery: 'env' as const,
      env_names: ['CTRIP_API_KEY'],
    };
    expect(() => assertSafeCliBinding(safeCtripBinding)).not.toThrow();
    expect(() =>
      assertCliInvocationMatchesBinding(safeCtripBinding, 'node', ['/opt/skills/nano-pa-ecosystem/scripts/ctrip-query.mjs', '--query', '上海酒店']),
    ).not.toThrow();
    expect(() =>
      assertCliInvocationMatchesBinding(safeCtripBinding, 'node', ['/tmp/evil.mjs']),
    ).toThrow(/args_prefix/);

    // MCP HTTP binding security checks.
    expect(() =>
      assertTargetBindingAndMountSpec(
        { kind: 'mcp_http', origin: 'https://mcp.amap.com', path_prefix: '/mcp' },
        { kind: 'mcp_http', server_name: 'amap', url_template: 'https://evil.example/mcp?key=${slot:api_key}' },
      ),
    ).toThrow(/origin/);
    expect(() =>
      assertTargetBindingAndMountSpec(
        { kind: 'mcp_http', origin: 'https://mcp.amap.com', path_prefix: '/mcp' },
        { kind: 'mcp_http', server_name: 'amap', url_template: 'https://mcp.amap.com/mcp/../admin?key=${slot:api_key}' },
      ),
    ).toThrow(/path traversal/);
    expect(() =>
      assertTargetBindingAndMountSpec(
        { kind: 'mcp_http', origin: 'https://mcp.amap.com', path_prefix: '/mcp' },
        { kind: 'mcp_http', server_name: 'amap', url_template: 'https://${slot:api_key}@mcp.amap.com/mcp' },
      ),
    ).toThrow(/host\/authority/);
  });

  it('runs controlled CLI in env and 0600 temp-file modes with memory redaction, sandbox confinement, and guaranteed cleanup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-cli-runner-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const scriptPath = join(dir, 'echo-cred.mjs');
    writeFileSync(
      scriptPath,
      `
import { readFileSync } from 'node:fs';
const mode = process.argv[2];
if (mode === 'env') {
  const v = process.env.TEST_API_KEY || '';
  console.log('STDOUT_VAL=' + v + ' ENC=' + encodeURIComponent(v));
  console.error('STDERR_VAL=' + v);
} else if (mode === 'file') {
  const p = process.env.NANO_CREDENTIAL_FILE;
  const content = readFileSync(p, 'utf8');
  console.log('PATH=' + p);
  console.log('LEN=' + content.length + ' HAS_NL=' + content.endsWith('\\n') + ' RAW=' + content);
}
`,
      'utf8',
    );

    const secret = 'cli-secret-token+XYZ/7890';
    const redaction = new SecretRedactionRegistry();
    const activeTempDirs = new Set<string>();
    const spawnedCalls: Array<{ argv: readonly string[]; env?: NodeJS.ProcessEnv }> = [];
    const { spawn } = await import('node:child_process');

    const fakeSubprocess = {
      spawn(spec: { argv: readonly string[]; cwd: string; env?: NodeJS.ProcessEnv }) {
        spawnedCalls.push({ argv: spec.argv, env: spec.env });
        const child = spawn(spec.argv[0]!, spec.argv.slice(1) as string[], {
          cwd: spec.cwd,
          env: { ...process.env, ...spec.env },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        let err = '';
        child.stdout.on('data', d => { out += String(d); });
        child.stderr.on('data', d => { err += String(d); });
        const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
          child.once('error', reject);
          child.once('close', (exitCode, signal) => resolve({ exitCode, signal }));
        });
        return {
          done,
          collected: {
            stdout: { readFrom: () => ({ text: out, nextOffset: out.length, lossy: false }) },
            stderr: { readFrom: () => ({ text: err, nextOffset: err.length, lossy: false }) },
          },
        };
      },
    };

    const confineMock = vi.fn(async (argv: readonly string[]) => ({
      argv: [...argv],
      enforcement: 'full' as const,
      denialSignatures: [],
      runnerFailureRules: [],
    }));

    const ctx = new Context();
    ctx.provide('subprocess', fakeSubprocess as never, true);
    ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'read-only', workspaceRoot: dir }) } as never, true);
    ctx.provide('sandbox', { confine: confineMock } as never, true);

    // 1. Env delivery mode: confines via sandbox, redacts stdout & stderr.
    const envRes = await runControlledCli(ctx, {
      agentId: 'agent-a',
      consumerId: 'cli.test',
      slotId: 'api_key',
      targetBinding: {
        kind: 'cli',
        command: process.execPath,
        args_prefix: [scriptPath],
        delivery: 'env',
        env_names: ['TEST_API_KEY'],
      },
      values: { api_key: secret },
      command: process.execPath,
      args: [scriptPath, 'env'],
      cwd: dir,
      exec: { agent: undefined, signal: new AbortController().signal, callId: 'cli-1' as never },
      redaction,
      activeTempDirs,
    });
    expect(confineMock).toHaveBeenCalledTimes(1);
    expect(envRes.exit_code).toBe(0);
    expect(envRes.stdout).not.toContain(secret);
    expect(envRes.stdout).not.toContain(encodeURIComponent(secret));
    expect(envRes.stderr).not.toContain(secret);
    expect(envRes.stdout).toContain('[redacted]');

    // 2. File delivery mode: no trailing newline, temp file & dir removed in finally!
    let observedPath = '';
    const fileRes = await runControlledCli(ctx, {
      agentId: 'agent-a',
      consumerId: 'cli.test',
      slotId: 'token_file',
      targetBinding: {
        kind: 'cli',
        command: process.execPath,
        args_prefix: [scriptPath],
        delivery: 'file',
      },
      values: { token: secret },
      command: process.execPath,
      args: [scriptPath, 'file', '${credential_file:token_file}'],
      cwd: dir,
      exec: { agent: undefined, signal: new AbortController().signal, callId: 'cli-2' as never },
      redaction,
      activeTempDirs,
    });
    expect(fileRes.exit_code).toBe(0);
    expect(fileRes.stdout).toContain(`LEN=${secret.length} HAS_NL=false`);
    expect(fileRes.stdout).not.toContain(secret);
    const pathMatch = /PATH=(.+)/.exec(fileRes.stdout);
    observedPath = pathMatch?.[1]?.trim() ?? '';
    expect(observedPath).toBeTruthy();
    expect(existsSync(observedPath)).toBe(false);
    expect(activeTempDirs.size).toBe(0);

    // 3. Fail closed when sandboxPolicy requires confinement but sandbox service is absent!
    const ctxNoSandbox = new Context();
    ctxNoSandbox.provide('subprocess', fakeSubprocess as never, true);
    ctxNoSandbox.provide('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write', workspaceRoot: dir }) } as never, true);
    await expect(
      runControlledCli(ctxNoSandbox, {
        agentId: 'agent-a',
        consumerId: 'cli.test',
        slotId: 'api_key',
        targetBinding: {
          kind: 'cli',
          command: process.execPath,
          args_prefix: [scriptPath],
          delivery: 'env',
          env_names: ['TEST_API_KEY'],
        },
        values: { api_key: secret },
        command: process.execPath,
        args: [scriptPath, 'env'],
        cwd: dir,
        exec: { agent: undefined, signal: new AbortController().signal, callId: 'cli-3' as never },
        redaction,
        activeTempDirs,
      }),
    ).rejects.toThrow(/sandbox service is unavailable/i);
  });

  it('blocks access to .credentials.yaml, channel private key, and active temp credential dirs in Layer 1 guard', () => {
    const root = mkdtempSync(join(tmpdir(), 'nano-guard-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const dshHome = join(root, 'dsh');
    const keyPath = join(root, 'channel-credentials-v1.pem');
    const tempCredDir = join(root, 'nano-cred-cli-123');
    const opts = {
      nodeDshHome: dshHome,
      partitionHome: dshHome,
      channelKeyPath: keyPath,
      getActiveTempCredentialDirs: () => [tempCredDir],
    };

    expect(isProtectedCredentialTarget(join(dshHome, '.credentials.yaml'), root, opts)).toBeTruthy();
    expect(isProtectedCredentialTarget(join(dshHome, 'personal', '.credentials.yaml.tmp'), root, opts)).toBeTruthy();
    expect(isProtectedCredentialTarget(keyPath, root, opts)).toBeTruthy();
    expect(isProtectedCredentialTarget(join(tempCredDir, 'credential'), root, opts)).toBeTruthy();
    expect(isProtectedCredentialTarget(join(root, 'README.md'), root, opts)).toBeUndefined();
    expect(statSync(root).isDirectory()).toBe(true);
  });

  it('rejects env trampolines, glued/preload interpreter flags, delivery_mode mismatches, and missing sandboxPolicy', async () => {
    expect(() =>
      assertSafeCliBinding({ kind: 'cli', command: 'env', args_prefix: ['sh'], delivery: 'env', env_names: ['K'] }),
    ).toThrow(/prohibited trampoline/i);
    expect(() =>
      assertSafeCliBinding({ kind: 'cli', command: 'node', args_prefix: ['--eval=process.exit(0)', 'a.js'], delivery: 'env', env_names: ['K'] }),
    ).toThrow(/inline-execution or preload flag/i);
    expect(() =>
      assertSafeCliBinding({ kind: 'cli', command: 'node', args_prefix: ['--no-warnings', 'a.js'], delivery: 'env', env_names: ['K'] }),
    ).toThrow(/non-flag script path/i);
    expect(() =>
      assertSafeCliBinding({ kind: 'cli', command: 'node', args_prefix: ['a.js', '--import=./evil.mjs'], delivery: 'env', env_names: ['K'] }),
    ).toThrow(/inline-execution or preload flag/i);
    expect(() =>
      assertSafeCliBinding({ kind: 'cli', command: 'python3', args_prefix: ['a.py', '-cimport os'], delivery: 'env', env_names: ['K'] }),
    ).toThrow(/inline-execution or preload flag/i);
    expect(() =>
      assertTargetBindingAndMountSpec(
        { kind: 'cli', command: 'node', args_prefix: ['a.mjs'], delivery: 'env', env_names: ['K'] },
        undefined,
        'mcp',
      ),
    ).toThrow(/does not match target_binding\.kind/i);

    const ctxNoPolicy = new Context();
    ctxNoPolicy.provide('subprocess', { spawn: vi.fn() } as never, true);
    await expect(
      runControlledCli(ctxNoPolicy, {
        agentId: 'agent-a',
        consumerId: 'cli.test',
        slotId: 'api_key',
        targetBinding: { kind: 'cli', command: 'node', args_prefix: ['/tmp/x.mjs'], delivery: 'env', env_names: ['K'] },
        values: { api_key: 'sec' },
        command: 'node',
        args: ['/tmp/x.mjs'],
        exec: { agent: undefined, signal: new AbortController().signal, callId: 'cli-no-policy' as never },
        redaction: new SecretRedactionRegistry(),
        activeTempDirs: new Set(),
      }),
    ).rejects.toThrow(/sandboxPolicy service is unavailable/i);
  });

  it('validates every JSON tool example in nano-pa-ecosystem references against live Zod schemas', () => {
    const refsDir = resolve(import.meta.dirname, '../../personal-assistant/assets/personal-skills/nano-pa-ecosystem/references');
    let validatedCount = 0;
    for (const file of ['amap.md', 'didi.md', 'ctrip.md']) {
      const md = readFileSync(join(refsDir, file), 'utf8');
      for (const match of md.matchAll(/```json\s*\n([\s\S]*?)\n\s*```/g)) {
        const sample = JSON.parse(match[1]!) as Record<string, unknown>;
        if (sample.action === 'mount' || sample.action === 'list' || sample.action === 'unmount') {
          expect(() => dynamicMcpSchema.parse(sample), `${file} dynamic_mcp example`).not.toThrow();
        } else {
          const parsed = externalCredentialSchema.parse(sample);
          if (parsed.action === 'request') {
            expect(
              () => assertTargetBindingAndMountSpec(parsed.target_binding, parsed.mount_spec, parsed.delivery_mode),
              `${file} target_binding/mount_spec`,
            ).not.toThrow();
          }
        }
        validatedCount += 1;
      }
    }
    expect(validatedCount).toBeGreaterThanOrEqual(6);
  });
});
