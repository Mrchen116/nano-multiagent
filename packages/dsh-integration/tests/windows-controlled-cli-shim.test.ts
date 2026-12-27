import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resetWindowsCmdShimCacheForTests } from '@nano/cli-runtime';
import { prepareControlledCliSpawn } from '../src/credentials/cli-runner.js';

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
});
