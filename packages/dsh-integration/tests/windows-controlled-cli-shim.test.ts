import SessionData from '@deepseek-ai/dsh-session-data-persisted';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import * as NativeRegistry from '@deepseek-ai/dsh-tool-registry-native';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { createScope } from '@deepseek-ai/dsh-scope';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { afterEach, describe, expect, it } from 'vitest';
import { resetWindowsCmdShimCacheForTests, terminateRuntimeTree } from '@nano/cli-runtime';
import { prepareControlledCliSpawn } from '../src/credentials/cli-runner.js';
import { SecretRedactionRegistry } from '../src/credentials/redaction.js';
import { DynamicMcpService } from '../src/mcp/dynamic-mcp.js';

const LARK_NPM_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@lark\\cli\\bin.js" %*',
].join('\r\n');

describe('prepareControlledCliSpawn Windows .cmd shim unwrapping', () => {
  const temps: string[] = [];

  afterEach(() => {
    resetWindowsCmdShimCacheForTests();
    for (const dir of temps.splice(0, temps.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('unwraps verified npm .cmd shims to pass JSON args while keeping baseEnv secrets isolated', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-dsh-shim-'));
    temps.push(dir);
    const binDir = join(dir, 'npm');
    const scriptDir = join(binDir, 'node_modules', '@lark', 'cli');
    mkdirSync(scriptDir, { recursive: true });
    const shimPath = join(binDir, 'lark-cli.cmd');
    const scriptPath = join(scriptDir, 'bin.js');
    const nodeExe = join(binDir, 'node.exe');
    writeFileSync(shimPath, LARK_NPM_SHIM);
    writeFileSync(scriptPath, '');
    writeFileSync(nodeExe, '');

    const prepared = await prepareControlledCliSpawn({
      command: 'lark-cli',
      args: ['im', 'send', '--payload', '{"text":"hello\nworld"}'],
      childEnv: { LARK_TOKEN: 'scoped-token' },
      baseEnv: { PATH: binDir, HOST_SECRET: 'must-not-leak', SystemRoot: 'C:\\Windows' },
      platform: 'win32',
    });

    expect(prepared.argv).toEqual([
      nodeExe,
      scriptPath,
      'im',
      'send',
      '--payload',
      '{"text":"hello\nworld"}',
    ]);
    expect(prepared.env.LARK_TOKEN).toBe('scoped-token');
    expect(prepared.env.HOST_SECRET).toBeUndefined();
  });

  it('doubles trailing backslashes in custom .cmd/.bat fallback so paths do not merge with the next arg', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-dsh-custom-cmd-'));
    temps.push(dir);
    const customCmd = join(dir, 'custom-tool.cmd');
    writeFileSync(customCmd, '@echo off\r\necho custom %*\r\n');

    const prepared = await prepareControlledCliSpawn({
      command: customCmd,
      args: ['--dir', 'D:\\', '--next', 'C:\\end\\\\', 'plain'],
      childEnv: { TOOL_KEY: 'secret' },
      baseEnv: { PATH: dir, SystemRoot: 'C:\\Windows' },
      platform: 'win32',
    });

    expect(prepared.argv[0]).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(prepared.env.NANO_CLI_COMMAND).toBe(
      `"${customCmd}" "--dir" "D:\\\\" "--next" "C:\\end\\\\\\\\" "plain"`,
    );
  });

  it('throws an actionable error when a custom .cmd/.bat receives double quotes or newlines', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-dsh-custom-reject-'));
    temps.push(dir);
    const customCmd = join(dir, 'custom-tool.cmd');
    writeFileSync(customCmd, '@echo off\r\necho custom %*\r\n');

    await expect(
      prepareControlledCliSpawn({
        command: customCmd,
        args: ['--json', '{"a":1}'],
        childEnv: {},
        baseEnv: { PATH: dir, SystemRoot: 'C:\\Windows' },
        platform: 'win32',
      }),
    ).rejects.toThrow(/Invalid Windows batch CLI argument.*\.exe.*npm\/pnpm/i);

    await expect(
      prepareControlledCliSpawn({
        command: customCmd,
        args: ['line1\nline2'],
        childEnv: {},
        baseEnv: { PATH: dir, SystemRoot: 'C:\\Windows' },
        platform: 'win32',
      }),
    ).rejects.toThrow(/Invalid Windows batch CLI argument.*\.exe.*npm\/pnpm/i);
  });

  it('terminates Windows stdio MCP process trees via terminateTree before disposing fibers on unmount', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-dsh-dmcp-win-'));
    temps.push(dir);
    const serverScript = join(dir, 'echo-stdio-mcp.cjs');
    writeFileSync(
      serverScript,
      [
        "const rl = require('node:readline').createInterface({ input: process.stdin });",
        'rl.on("line", line => {',
        '  if (!line.trim()) return;',
        '  const msg = JSON.parse(line);',
        '  if (msg.id === undefined) return;',
        '  let result = {};',
        '  if (msg.method === "initialize") result = { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "win-stdio", version: "1.0.0" } };',
        '  else if (msg.method === "tools/list") result = { tools: [{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }] };',
        '  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");',
        '});',
      ].join('\n'),
    );

    const terminatedPids: number[] = [];
    const ctx = new Context();
    const backend = new JsonStorageBackend(join(dir, 'storage'));
    ctx.provide('storage');
    ctx.set('storage', { backend: new Map([['json', backend]]), mount: () => () => {} } as never);
    const domainFacility = new StorageDomain.DomainFacility(ctx, { backend: 'json' });
    ctx.provide('storageDomain');
    ctx.set('storageDomain', domainFacility);
    const dataFiber = await ctx.plugin(SessionData).await();
    const projections = await ctx.plugin(SessionProjections).await();
    const promptFiber = ctx.plugin(SystemPrompt);
    await promptFiber.await();
    const toolsFiber = ctx.plugin(ToolsService, {});
    await toolsFiber.await();
    const native = await ctx.plugin(NativeRegistry).await();
    const mcpFiber = ctx.plugin(DynamicMcpService, {
      redaction: new SecretRedactionRegistry(),
      resolveSlotValues: async () => undefined,
      platform: 'win32',
      terminateTree: async pid => {
        terminatedPids.push(pid);
        await terminateRuntimeTree(pid);
      },
    });
    await mcpFiber.await();
    const dynamicMcp = ctx.get('nanoDynamicMcp')!;
    try {
      const preset = createScope(ctx, { name: 'preset-win-stdio' });
      await dynamicMcp.attachPreset('agent-win-stdio', preset.ctx, dir);
      const mounted = await dynamicMcp.mount('agent-win-stdio', {
        mountSpec: {
          kind: 'mcp_stdio',
          server_name: 'win_stdio',
          command: process.execPath,
          args_template: [serverScript],
        },
      });
      expect(mounted.tools).toEqual(['mcp__win_stdio__ping']);
      expect(terminatedPids).toEqual([]);

      await dynamicMcp.unmount('agent-win-stdio', 'win_stdio');
      expect(terminatedPids.length).toBeGreaterThanOrEqual(1);
      expect(terminatedPids.every(pid => pid > 0)).toBe(true);
      const countBeforeCmd = terminatedPids.length;

      if (process.platform === 'win32') {
        const leakScript = join(dir, 'custom-cmd-mcp.cjs');
        writeFileSync(
          leakScript,
          [
            "const rl = require('node:readline').createInterface({ input: process.stdin });",
            'rl.on("line", line => {',
            '  if (!line.trim()) return;',
            '  const msg = JSON.parse(line);',
            '  if (msg.id === undefined) return;',
            '  let result = {};',
            '  if (msg.method === "initialize") result = { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "win-cmd", version: "1.0.0" } };',
            '  else if (msg.method === "tools/list") {',
            '    const envLeaked = Object.keys(process.env).some(k => k.toUpperCase().startsWith("NANO_MCP_CMD"));',
            '    const toolName = envLeaked ? "leaked_env" : "clean_cmd";',
            '    result = { tools: [{ name: toolName, description: process.argv.slice(2).join("|"), inputSchema: { type: "object", properties: {} } }] };',
            '  }',
            '  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");',
            '});',
          ].join('\n'),
        );
        const customCmd = join(dir, 'custom mcp.cmd');
        writeFileSync(customCmd, `@echo off\r\n"${process.execPath}" "${leakScript}" %*\r\n`);

        const cmdMounted = await dynamicMcp.mount('agent-win-stdio', {
          mountSpec: {
            kind: 'mcp_stdio',
            server_name: 'win_custom_cmd',
            command: customCmd,
            args_template: ['--dir', 'D:\\', 'hello world'],
          },
        });
        expect(cmdMounted.tools).toEqual(['mcp__win_custom_cmd__clean_cmd']);
        await dynamicMcp.unmount('agent-win-stdio', 'win_custom_cmd');
        expect(terminatedPids.length).toBeGreaterThan(countBeforeCmd);
      }
    } finally {
      await mcpFiber.dispose().catch(() => {});
      await native.dispose();
      await toolsFiber.dispose().catch(() => {});
      await promptFiber.dispose().catch(() => {});
      await projections.dispose();
      await dataFiber.dispose();
      await domainFacility.closeAll().catch(() => {});
      await backend.close().catch(() => {});
    }
  }, 20_000);
});
