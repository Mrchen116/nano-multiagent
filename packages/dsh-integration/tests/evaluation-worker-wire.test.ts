import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);
const root = new URL('../../../', import.meta.url);

it.each([
  ['halo', [
    'client = run.NodeWorkerClient()',
    'try:',
    '    result = client.request("shutdown", {})',
    '    assert result == {"bye": True}, result',
    '    client._proc.stdin.close()',
    '    client._proc.wait(timeout=10)',
    'finally:',
    '    if client._proc.poll() is None: client.close()',
  ]],
  ['dolphinbench', [
    'client = run.ServiceBridge(Path.cwd(), dict(os.environ))',
    'try:',
    '    payload = dict(api="openai-completions", baseURL="http://127.0.0.1", apiKeyEnv="NANO_EVAL_FIXTURE", model="fixture", contextWindow=8192, reasoningEffort="low", timeZone="UTC")',
    '    assert client.call("init", payload) == {"ok": True}',
    '    assert client.call("close", {}) == {"ok": True}',
    'finally:',
    '    client.close()',
  ]],
] as const)('round trips the %s Python client through its real stdio worker', async (name, request) => {
  const program = ['import sys, os', 'from pathlib import Path', 'sys.path.insert(0, sys.argv[1])',
    'import run', ...request, 'print("done")'].join('\n');
  const result = await run('python3', ['-c', program, 'evals/' + name], { cwd: root, timeout: 45_000 });
  expect(result.stdout.trim()).toBe('done');
}, 50_000);
