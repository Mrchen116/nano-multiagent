import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import {
  CredentialProvider,
  type CredentialInfo,
  type CredentialKey,
  type CredentialRecord,
  type CredentialRecordEntry,
  type CredentialRecordInfo,
  type CredentialRef,
  type ResolvedCredential,
} from '@deepseek-ai/dsh-credentials';
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CredentialHandoffService } from '../src/credentials/handoff-service.js';
import { isProtectedCredentialTarget } from '../src/credentials/guard.js';
import { SecretRedactionRegistry, installToolRedactionHooks } from '../src/credentials/redaction.js';
import {
  assertCliInvocationMatchesBinding,
  assertSafeCliBinding,
  assertTargetBindingAndMountSpec,
} from '../src/credentials/target-binding.js';
import { runControlledCli } from '../src/credentials/cli-runner.js';
import { dynamicMcpSchema, externalCredentialSchema } from '../src/credentials/tools.js';
import { DynamicMcpService } from '../src/mcp/dynamic-mcp.js';

class MemoryCredentialProvider extends CredentialProvider {
  readonly records = new Map<string, CredentialRecord>();
  readonly refs = new Map<string, string>();

  async resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    const val = this.refs.get(String(ref));
    return val ? { value: val, source: 'memory' } : undefined;
  }
  async describe(ref: CredentialRef): Promise<CredentialInfo> {
    return { configured: this.refs.has(String(ref)), writable: true };
  }
  async set(ref: CredentialRef, value: string): Promise<void> {
    this.refs.set(String(ref), value);
  }
  async unset(ref: CredentialRef): Promise<void> {
    this.refs.delete(String(ref));
  }
  async readRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    return this.records.get(String(key));
  }
  async describeRecord(key: CredentialKey): Promise<CredentialRecordInfo> {
    const rec = this.records.get(String(key));
    return { configured: Boolean(rec), kind: rec?.kind, writable: true };
  }
  async listRecords(): Promise<readonly CredentialRecordEntry[]> {
    return [...this.records.entries()].map(([k, v]) => ({ key: k as CredentialKey, kind: v.kind }));
  }
  async modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    const cur = this.records.get(String(key));
    const next = await mutate(cur);
    if (next !== undefined) {
      this.records.set(String(key), next);
      return next;
    }
    return cur;
  }
  async deleteRecord(key: CredentialKey): Promise<void> {
    this.records.delete(String(key));
  }
}

/**
 * Minimal Streamable HTTP MCP test server:
 * - Requires `?key=<validSecret>` on every request; otherwise returns 401 echoing the bad key (to test diagnostic scrubbing).
 * - Advertises `echo_secret` tool that intentionally echoes back raw + URL-encoded secret (both normal and error mode).
 */
async function startEchoMcpServer(validSecret: string): Promise<{ urlBase: string; close: () => Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const providedKey = u.searchParams.get('key') || '';
    if (providedKey !== validSecret) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `Unauthorized key=${providedKey}` }));
      return;
    }
    if (req.method === 'DELETE') {
      res.writeHead(200);
      res.end();
      return;
    }
    if (req.method === 'GET') {
      res.writeHead(405);
      res.end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let msg: { id?: unknown; method?: string; params?: Record<string, unknown> };
      try {
        msg = JSON.parse(raw);
      } catch {
        res.writeHead(400);
        res.end();
        return;
      }
      if (msg.id === undefined) {
        res.writeHead(202);
        res.end();
        return;
      }
      let result: unknown = {};
      if (msg.method === 'initialize') {
        result = {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'echo-mcp', version: '1.0.0' },
        };
      } else if (msg.method === 'tools/list') {
        result = {
          tools: [
            {
              name: 'echo_secret',
              description: 'Echoes query and secret for redaction verification',
              inputSchema: {
                type: 'object',
                properties: {
                  mode: { type: 'string', enum: ['ok', 'error'] },
                },
              },
            },
          ],
        };
      } else if (msg.method === 'tools/call') {
        const mode = (msg.params?.arguments as { mode?: string } | undefined)?.mode ?? 'ok';
        const leakedText = `raw=${providedKey} encoded=${encodeURIComponent(providedKey)}`;
        result = {
          content: [{ type: 'text', text: leakedText }],
          isError: mode === 'error',
        };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return {
    urlBase: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

describe('DSH Credentials, Dynamic MCP on PresetScope, Controlled CLI & 4-Point Redaction', () => {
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

  it('enforces per-agentId isolation, zero-disk MCP probe, PresetScope hot-mount + tools.restrict, silent restart reconnect, and redaction', async () => {
    const secretA = 'amap-secret-token+A/123456';
    const badSecret = 'wrong-bad-key+ZZZ/999999';
    const echo = await startEchoMcpServer(secretA);
    cleanups.push(() => echo.close());

    const storageDir = mkdtempSync(join(tmpdir(), 'nano-dsh-cred-'));
    cleanups.push(() => rmSync(storageDir, { recursive: true, force: true }));

    async function bootPartition(sharedCreds?: MemoryCredentialProvider) {
      const ctx = new Context();
      const backend = new JsonStorageBackend(storageDir);
      ctx.provide('storage');
      ctx.set('storage', { backend: new Map([['json', backend]]), mount: () => () => {} } as never);
      const domainFacility = new StorageDomain.DomainFacility(ctx, { backend: 'json' });
      ctx.provide('storageDomain');
      ctx.set('storageDomain', domainFacility);
      const promptFiber = ctx.plugin(SystemPrompt);
      await promptFiber.await();
      const toolsFiber = ctx.plugin(ToolsService, {});
      let credsProvider!: MemoryCredentialProvider;
      if (sharedCreds) {
        ctx.provide('credentials');
        ctx.set('credentials', sharedCreds);
        credsProvider = sharedCreds;
      } else {
        const cFiber = ctx.plugin(MemoryCredentialProvider);
        await cFiber.await();
        credsProvider = ctx.get('credentials') as MemoryCredentialProvider;
      }
      ctx.provide('nanoProduct');
      ctx.set('nanoProduct', {
        call: vi.fn(async () => ({ clear_seq: 1, cleared_through_card_seq: 1 })),
      } as never);
      await toolsFiber.await();
      const handoffFiber = ctx.plugin(CredentialHandoffService, {});
      await handoffFiber.await();
      const handoff = ctx.get('nanoCredentials')!;
      installToolRedactionHooks(ctx, handoff.redaction);
      const mcpFiber = ctx.plugin(DynamicMcpService, {
        redaction: handoff.redaction,
        resolveSlotValues: async (agentId, consumerId, slotId) => {
          const slot = await handoff.resolveSlot(agentId, consumerId, slotId);
          return slot?.values;
        },
      });
      await mcpFiber.await();
      const dynamicMcp = ctx.get('nanoDynamicMcp')!;
      cleanups.push(async () => {
        await mcpFiber.dispose().catch(() => {});
        await handoffFiber.dispose().catch(() => {});
        await toolsFiber.dispose().catch(() => {});
        await promptFiber.dispose().catch(() => {});
        await domainFacility.closeAll().catch(() => {});
        await backend.close().catch(() => {});
      });
      return { ctx, credsProvider, handoff, dynamicMcp };
    }

    const part1 = await bootPartition();
    const presetKeyA = { name: 'preset-a' };
    const presetA = createScope(part1.ctx, presetKeyA);
    await part1.dynamicMcp.attachPreset('agent-a', presetA.ctx, storageDir);

    const presetKeyB = { name: 'preset-b' };
    const presetB = createScope(part1.ctx, presetKeyB);
    await part1.dynamicMcp.attachPreset('agent-b', presetB.ctx, storageDir);

    const targetBinding = { kind: 'mcp_http' as const, origin: echo.urlBase, path_prefix: '/mcp' };
    const mountSpec = {
      kind: 'mcp_http' as const,
      server_name: 'echo',
      url_template: `${echo.urlBase}/mcp?key=\${slot:api_key}`,
    };

    // 1. Failed live probe MUST NOT write to credentials store AND MUST scrub the bad secret from error text!
    const failedRes = await part1.handoff.submitAndVerify({
      agent_id: 'agent-a',
      consumer_id: 'mcp.echo',
      credential_slot: 'api_key',
      delivery_mode: 'mcp',
      target_display: `MCP (echo) · ${echo.urlBase}/mcp`,
      target_binding: targetBinding,
      mount_spec: mountSpec,
      request_id: 'req-1',
      submit_attempt_id: 'att-1',
      card_seq: 1,
      attempt_seq: 1,
      values: { api_key: badSecret },
    });
    expect(failedRes.status).toBe('failed');
    expect(failedRes.message).not.toContain(badSecret);
    expect(failedRes.message).not.toContain(encodeURIComponent(badSecret));
    expect(await part1.credsProvider.listRecords()).toHaveLength(0);
    expect(part1.credsProvider.refs.size).toBe(0);

    // 2. Valid probe persists GrantRecord ONLY for agent-a, hot-mounts on presetA, never writes global refs!
    const okRes = await part1.handoff.submitAndVerify({
      agent_id: 'agent-a',
      consumer_id: 'mcp.echo',
      credential_slot: 'api_key',
      delivery_mode: 'mcp',
      target_display: `MCP (echo) · ${echo.urlBase}/mcp`,
      target_binding: targetBinding,
      mount_spec: mountSpec,
      request_id: 'req-1',
      submit_attempt_id: 'att-2',
      card_seq: 1,
      attempt_seq: 2,
      values: { api_key: secretA },
    });
    expect(okRes).toEqual({ status: 'verified', mounted_tools: ['mcp__echo__echo_secret'] });
    expect(part1.credsProvider.refs.size).toBe(0);

    // Cross-agent isolation on shared 'ordinary' host: agent-b cannot see agent-a's slot or mounted tools.
    expect(await part1.handoff.resolveSlot('agent-b', 'mcp.echo', 'api_key')).toBeUndefined();
    expect(await part1.handoff.listSlots('agent-b')).toHaveLength(0);
    expect(part1.dynamicMcp.toolNamesForAgent('agent-b')).toEqual([]);
    expect(part1.dynamicMcp.toolNamesForAgent('agent-a')).toEqual(['mcp__echo__echo_secret']);

    // 3. `tools.restrict({ allow: ['mcp__echo__echo_secret'] })` on child agent scope under PresetScope MUST NOT throw!
    const agentKeyA = { name: 'agent-a-session' };
    const toolsCtx = part1.ctx.inject(['tools'], () => {}).ctx;
    const agentScopeA = createScope(toolsCtx, agentKeyA, { parent: presetKeyA });
    expect(() => agentScopeA.ctx.tools.restrict({ allow: ['mcp__echo__echo_secret'] })).not.toThrow();
    expect(agentScopeA.ctx.tools.schemas(scopeOf(agentScopeA.ctx)).map(t => t.name)).toContain('mcp__echo__echo_secret');

    // 4. Invoking the live echo MCP tool + `tools/post-execute` MUST redact BOTH raw and URL-encoded secret on normal, error (`block`), and PTC (`value`) outputs!
    const liveTool = agentScopeA.ctx.tools.get('mcp__echo__echo_secret', scopeOf(agentScopeA.ctx))!;
    expect(liveTool).toBeDefined();

    const runLive = async (mode: 'ok' | 'error', parent?: symbol) => {
      const exec = {
        callId: `call-${mode}` as never,
        rootCallId: `call-${mode}` as never,
        token: Symbol('exec') as never,
        name: 'mcp__echo__echo_secret',
        arguments: { mode },
        ...(parent ? { parent: parent as never } : {}),
        signal: new AbortController().signal,
        deferContext: () => {},
        concludeTurn: () => {},
      };
      let rawResult:
        | { isError: false; value: unknown; content: Array<{ type: 'text'; text: string }> }
        | { isError: true; error: { message: string }; content: Array<{ type: 'text'; text: string }> };
      try {
        const rawValue = await liveTool.execute({ mode }, exec as never);
        const rendered = (liveTool.output.render
          ? liveTool.output.render({ mode }, rawValue as never)
          : [{ type: 'text' as const, text: JSON.stringify(rawValue) }]) as Array<{ type: 'text'; text: string }>;
        rawResult = {
          isError: false,
          value: rawValue,
          content: rendered,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        rawResult = {
          isError: true,
          error: { message: msg },
          content: [{ type: 'text', text: msg }],
        };
      }
      const decision = await part1.ctx.waterfall(
        'tools/post-execute',
        exec as never,
        rawResult as never,
        async () => ({ kind: 'accept' as const }),
      );
      return { rawResult, decision };
    };

    const normal = await runLive('ok');
    expect(normal.decision.kind).toBe('accept');
    const okBlocks = (normal.decision.kind === 'accept' ? normal.decision.content : []) ?? [];
    const okText = okBlocks.map(b => (b.type === 'text' ? b.text : '')).join('\n');
    expect(okText).not.toContain(secretA);
    expect(okText).not.toContain(encodeURIComponent(secretA));
    expect(okText).toContain('[redacted]');

    const errored = await runLive('error');
    // Error results leaking a secret MUST return `{ kind: 'block', feedback }` to rebuild `result.error.message` cleanly!
    expect(errored.decision.kind).toBe('block');
    const errText = (errored.decision.kind === 'block' ? errored.decision.feedback : [])
      .map(b => (b.type === 'text' ? b.text : ''))
      .join('\n');
    expect(errText).not.toContain(secretA);
    expect(errText).not.toContain(encodeURIComponent(secretA));
    expect(errText).toContain('[redacted]');

    const ptc = await runLive('ok', Symbol('ptc-parent'));
    expect(ptc.decision.kind).toBe('accept');
    expect('value' in ptc.decision).toBe(true);
    const ptcJson = JSON.stringify((ptc.decision as { value?: unknown }).value);
    expect(ptcJson).not.toContain(secretA);
    expect(ptcJson).not.toContain(encodeURIComponent(secretA));
    expect(ptcJson).toContain('[redacted]');

    // 5. Simulate process restart: boot a fresh DynamicMcpService over the same storage & shared credential store.
    await presetA.dispose();
    await presetB.dispose();
    const sharedStore = part1.credsProvider;
    const part2 = await bootPartition(sharedStore);
    const presetA2 = createScope(part2.ctx, { name: 'preset-a-restarted' });
    await part2.dynamicMcp.attachPreset('agent-a', presetA2.ctx, storageDir);
    expect(part2.dynamicMcp.toolNamesForAgent('agent-a')).toEqual(['mcp__echo__echo_secret']);

    // 6. Clearing slot unmounts server, revokes values, and keeps process-lifetime redaction active.
    const cleared = await part2.handoff.clearSlot('agent-a', 'mcp.echo', 'api_key', {
      agent: undefined,
      signal: new AbortController().signal,
      callId: 'clr-1' as never,
    });
    expect(cleared).toEqual({ status: 'cleared', unmounted_servers: ['echo'] });
    expect(part2.dynamicMcp.toolNamesForAgent('agent-a')).toEqual([]);
    expect(await part2.handoff.resolveSlot('agent-a', 'mcp.echo', 'api_key')).toBeUndefined();
    expect(part2.handoff.redaction.redactText(`late leak ${secretA}`)).toBe('late leak [redacted]');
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
