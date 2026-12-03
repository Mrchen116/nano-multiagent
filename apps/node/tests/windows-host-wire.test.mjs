// Run immediately after compiling the two helpers, without touching a user's scheduled tasks.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';

const run = promisify(execFile);
test('both Windows executables reject undeclared commands and arity before side effects', {skip:process.platform !== 'win32'}, async () => {
  for (const name of ['GatewayHost','DesktopGatewayHost']) {
    const executable = resolve('apps/node/lib', name + '.exe');
    const options = {windowsHide:true,timeout:15_000};
    const result = await run(executable,['birth',String(process.pid)],options);
    assert.match(result.stdout.trim(), /^\d+$/);
    for (const argv of [['unknown-command'],['birth'],['boot','extra'],['start','c','1','true','--invalid','x']]) {
      await assert.rejects(run(executable,argv,options), e => e.code === 1 && /invalid|unknown/i.test(e.stderr));
    }
  }
});
