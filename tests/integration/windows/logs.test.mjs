import {test} from 'node:test';
import assert from 'node:assert/strict';
import {diagnostics} from './logs.mjs';

test('reject hidden failures including repeated forbidden responses across processes', () => {
  for (const input of ['unsupported_message_type','Close(1008)','{"code":1008}','startup_stalled','RPC -32004','HTTP 400','[im-gateway] node=n frame=msg rejected (400): Error: invalid_message']) {
    assert.equal(diagnostics([['gateway',input]],true).errors.length,1,input);
  }
  const logs = [['gateway','HTTP 403'],['im','status=403']];
  assert.equal(diagnostics(logs,false).errors.length,1);
  const retry = 'WARN work_sync_forbidden_retry status=403 code=scope_not_allowed event_id=X attempt=1/3';
  assert.deepEqual(diagnostics([['gateway',retry + '\n' + retry]],true,'X').errors,[]);
  assert.equal(diagnostics([['gateway',retry + '\n' + retry]],true,'Y').errors.length,1);
  assert(diagnostics([['gateway',Array(4).fill(retry).join('\n')]],true,'X').errors.length);
  const entry = diagnostics([['host','Error: secret=private\nError: CreateProcess failed']],false);
  assert(!JSON.stringify(entry).includes('private'));
  assert(JSON.stringify(entry).includes('CreateProcess'));
  assert.deepEqual(diagnostics([['im','elapsed_ms=1008\nHTTP 403\nelapsed_ms=400']],true).errors,[]);
});
