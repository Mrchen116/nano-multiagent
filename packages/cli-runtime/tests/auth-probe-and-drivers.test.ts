import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildWindowsSafeSpawnSpec,
  classifyCliError,
  hostedWorkerMcp,
  identifyHostedAcpTool,
  isCliSessionLostError,
  isNativeSubagentToolName,
  probeCliAuthStatus,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeFakeBinary(exitCode: number, output = '', stream = 'stdout'): string {
  const dir = mkdtempSync(join(tmpdir(), 'nano-auth-probe-'));
  tempDirs.push(dir);
  return writeCliFixture(join(dir, 'fake-cli'), `
    process.${stream}.write(${JSON.stringify(output)} + '\\n');
    process.exitCode = ${exitCode};
  `);
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('buildWindowsSafeSpawnSpec', () => {
  it('passes non-batch binaries directly without shell wrapper', () => {
    const spec = buildWindowsSafeSpawnSpec('/usr/local/bin/codex', ['login', 'status'], { PATH: '/usr/bin' }, 'darwin');
    expect(spec.command).toBe('/usr/local/bin/codex');
    expect(spec.args).toEqual(['login', 'status']);
    expect(spec.windowsVerbatimArguments).toBe(false);
  });

  it('wraps Windows .cmd/.bat shims via cmd.exe /d /v:off /s /c without shell: true', () => {
    const spec = buildWindowsSafeSpawnSpec(
      'C:\\Tools\\codex.cmd',
      ['login', 'status'],
      { SystemRoot: 'C:\\Windows', NANO_CLI_COMMAND: 'user' },
      'win32',
    );
    expect(spec.command).toContain('cmd.exe');
    expect(spec.args).toEqual(['/d', '/v:off', '/s', '/c', '"set "NANO_CLI_COMMAND_="&%NANO_CLI_COMMAND_%"']);
    expect(spec.env.NANO_CLI_COMMAND).toBe('user');
    expect(spec.env.NANO_CLI_COMMAND_).toBe('"C:\\Tools\\codex.cmd" "login" "status"');
    expect(spec.windowsVerbatimArguments).toBe(true);
  });

  it('rejects quotes or newlines in Windows batch arguments', () => {
    expect(() =>
      buildWindowsSafeSpawnSpec('C:\\Tools\\codex.cmd', ['bad"arg'], { SystemRoot: 'C:\\Windows' }, 'win32'),
    ).toThrow(/Invalid Windows batch worker argument/);
  });
});

describe('probeCliAuthStatus', () => {
  it('classifies codex login status exit 0 as authenticated and non-zero as unauthenticated', async () => {
    const okBin = makeFakeBinary(0, 'Logged in using ChatGPT');
    const badBin = makeFakeBinary(1, 'Not logged in', 'stderr');
    const oldBin = makeFakeBinary(2, 'error: unknown command login', 'stderr');

    expect((await probeCliAuthStatus('codex', okBin, process.env)).auth_status).toBe('authenticated');
    expect((await probeCliAuthStatus('codex', badBin, process.env)).auth_status).toBe('unauthenticated');
    expect((await probeCliAuthStatus('codex', oldBin, process.env)).auth_status).toBe('unknown');
  });

  it('parses claude auth status JSON including loginExpiresAt expiry checks', async () => {
    const okBin = makeFakeBinary(0, '{"loggedIn":true,"loginExpiresAt":"2099-01-01T00:00:00Z"}');
    const expiredBin = makeFakeBinary(0, '{"loggedIn":true,"loginExpiresAt":"2020-01-01T00:00:00Z"}');
    const loggedOutBin = makeFakeBinary(0, '{"loggedIn":false}');
    const brokenBin = makeFakeBinary(0, 'not json');

    const now = () => new Date('2026-12-11T00:00:00Z');
    expect((await probeCliAuthStatus('claude', okBin, process.env, 5000, now)).auth_status).toBe('authenticated');
    expect((await probeCliAuthStatus('claude', expiredBin, process.env, 5000, now)).auth_status).toBe('unauthenticated');
    expect((await probeCliAuthStatus('claude', loggedOutBin, process.env, 5000, now)).auth_status).toBe('unauthenticated');
    expect((await probeCliAuthStatus('claude', brokenBin, process.env, 5000, now)).auth_status).toBe('unknown');
  });

  it('classifies antigravity agy login --status exit 0 / 1 / other', async () => {
    const okBin = makeFakeBinary(0);
    const loggedOutBin = makeFakeBinary(1);
    const otherBin = makeFakeBinary(2);

    expect((await probeCliAuthStatus('antigravity', okBin, process.env)).auth_status).toBe('authenticated');
    expect((await probeCliAuthStatus('antigravity', loggedOutBin, process.env)).auth_status).toBe('unauthenticated');
    expect((await probeCliAuthStatus('antigravity', otherBin, process.env)).auth_status).toBe('unknown');
  });
});

describe('classifyCliError & subagent/ACP guards', () => {
  it('maps Codex, Claude, and Antigravity auth and rate-limit signals accurately', () => {
    expect(classifyCliError('codex', 'JSON-RPC 401 unauthorized token expired').category).toBe('cli_auth_required');
    expect(classifyCliError('codex', 'usage_limit reached 429').category).toBe('cli_rate_limited');
    expect(classifyCliError('claude', 'authentication_error: please run /login').category).toBe('cli_auth_required');
    expect(classifyCliError('claude', 'rate_limit_error: 5-hour limit exceeded').category).toBe('cli_rate_limited');
    expect(classifyCliError('antigravity', 'UNAUTHENTICATED credentials expired', -32000).category).toBe('cli_auth_required');
    expect(classifyCliError('antigravity', 'RESOURCE_EXHAUSTED quota exceeded', 429).category).toBe('cli_rate_limited');
    expect(classifyCliError('codex', 'syntax error in script').category).toBeNull();
  });

  it('detects session loss, native subagent tools, and wildcard nano-host ACP binding', () => {
    expect(isCliSessionLostError('Error: thread not found on disk')).toBe(true);
    expect(isNativeSubagentToolName('Agent')).toBe(true);
    expect(isNativeSubagentToolName('Task')).toBe(true);
    expect(isNativeSubagentToolName('mcp__nano-host__delegate_worker')).toBe(false);

    const hosted = hostedWorkerMcp(undefined, undefined, undefined, undefined, {
      server: 'nano-host',
      launch: { command: 'node', args: [], env: {} },
      tools: ['send_message'],
      approveAll: true,
    });
    expect(
      identifyHostedAcpTool(
        hosted,
        ['call_mcp_tool'],
        ['MCP Tool mcp__weather__forecast'],
        'execute',
        { ServerName: 'nano-host', ToolName: 'mcp__weather__forecast' },
      ),
    ).toBe('bound');
  });
});
