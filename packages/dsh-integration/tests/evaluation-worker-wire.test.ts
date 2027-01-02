import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);
const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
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
  const result = await run(pythonBin, ['-c', program, 'evals/' + name], { cwd: root, timeout: 45_000 });
  expect(result.stdout.trim()).toBe('done');
}, 50_000);

it.each(['stalled', 'exit-on-close'])('bounds a partial reply and reaps the worker tree (%s)', async mode => {
  const program = [
    'import json, sys, tempfile',
    'from pathlib import Path',
    'from evals.eval_common import NodeWorkerClient',
    'with tempfile.TemporaryDirectory(prefix="worker 空格 ") as tmp:',
    '    script = Path(tmp) / "silent.mjs"',
    '    script.write_text(sys.argv[1], encoding="utf-8")',
    '    client = NodeWorkerClient(script, Path.cwd())',
    '    try:',
    '        ids = client.request("identify", {"text": "测试"}, timeout_s=10)',
    '        try: client.request("partial", {}, timeout_s=0.15)',
    '        except TimeoutError: pass',
    '        else: raise AssertionError("expected a bounded read")',
    '    finally: client.close()',
    '    assert client._proc.poll() is not None',
    '    print(json.dumps(ids))',
  ].join('\n');
  const worker = `
    import {spawn} from 'node:child_process';
    import {createInterface} from 'node:readline';
    const child = spawn(process.execPath,['-e','setTimeout(()=>process.exit(),30000)'],{stdio:'ignore'});
    createInterface({input:process.stdin}).on('line', line => {
      const req = JSON.parse(line);
      if (req.op === 'identify' && req.payload.text === '测试') {
        console.log(JSON.stringify({id:req.id,ok:true,result:{pid:process.pid,child:child.pid}}));
      } else if (req.op === 'shutdown' && '${mode}' === 'exit-on-close') process.exit(17);
      else process.stdout.write('{');
    });
    setInterval(()=>{},1000);
  `;
  const result = await run(pythonBin, ['-c', program, worker], { cwd: root, timeout: 30_000 });
  const {pid, child} = JSON.parse(result.stdout);
  for (const id of [pid, child]) await expect.poll(() => {
    try { process.kill(id, 0); return 'live'; }
    catch (error) { return (error as NodeJS.ErrnoException).code; }
  }, {timeout: 3000}).toBe('ESRCH');
}, 35_000);
