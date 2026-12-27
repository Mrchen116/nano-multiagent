import {test} from 'node:test';
import {createRequire} from 'node:module';
import {observeWorkSync} from './faults.cjs';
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

test('reject ordinary WorkSync 400s even without HTTP status in gateway logs', async () => {
  const fastify = createRequire(new URL('../../../apps/im-server/package.json',import.meta.url))('fastify')();
  const records = [];
  let injecting = true;
  observeWorkSync(fastify, name => name === 'malformed' && injecting, name => records.push(name));
  const journal = '/im/v1/gateway/work-sync/journals/ci';
  const options = {config: {workSync:true}};
  fastify.post(journal + '/events',options,async (req,reply) => {
    assert.equal(req.body.events[0].payload.run_id, req.body.events[0].event_id === 'target' ? false : 'ok');
    return reply.code(400).send({detail:'invalid_event'});
  });
  fastify.get(journal,options,async (_,reply) => reply.code(400).send({detail:'invalid_work_progress'}));
  const append = id => fastify.inject({method:'POST',url:journal+'/events',payload:{events:[{event_id:id,payload:{run_id:'ok'}}]}});
  try {
    assert.equal((await append('target')).statusCode,400);
    assert.deepEqual(records,['malformed.results']);
    assert.equal((await append('other')).statusCode,400);
    injecting = false;
    assert.equal((await fastify.inject(journal)).statusCode,400);
    assert.deepEqual(records,['malformed.results','unexpected400','unexpected400']);
    // A replay after clearing the injection must fail even for the original id.
    assert.equal((await append('target')).statusCode,400);
    assert.deepEqual(records.slice(3),['unexpected400','malformed.results']);
  } finally { await fastify.close(); }
});
