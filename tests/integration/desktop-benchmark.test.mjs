import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {stream} from './windows/probes.mjs';

const {WebSocketServer} =
  createRequire(new URL('../../apps/im-server/package.json',import.meta.url))('ws');

test('observe frames on receipt, preserve the smoke event queue and both handshakes',{timeout:10000},async t => {
  const server = new WebSocketServer({host:'127.0.0.1',port:0});
  t.after(() => server.close());
  await once(server,'listening');
  for (const seed of [false,true]) {
    server.once('connection',socket => {
      const send = () => {
        socket.send(JSON.stringify(seed ? {op:'pong'} : {event_type:'stream.ready'}));
        socket.send(JSON.stringify({event_type:'message.created',data:{message_id:'test'}}));
      };
      if (seed) socket.once('message',send);
      else send();
    });
    const received = Promise.withResolvers();
    const channel = stream('http://127.0.0.1:' + server.address().port,'test',{},{
      seed,onMessage:received.resolve
    });
    try {
      await channel.ready;
      assert.deepEqual(await received.promise,{message_id:'test'});
      assert.deepEqual(channel.events,[{message_id:'test'}]);
    } finally { channel.ws.terminate(); }
  }
});

test('reject non-host files, redact failure data and protect prior output',{
  skip:!['darwin','win32'].includes(process.platform)
},t => {
  const dir = mkdtempSync(join(tmpdir(),'bench-test-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const output = join(dir,'sample.json');
  const file = join(dir,'private-marker');
  writeFileSync(file,'private-marker');
  const run = () => spawnSync(process.execPath,['tests/integration/desktop-benchmark.mjs',file,'a'.repeat(40),output],
    {encoding:'utf8',env:{...process.env,RUNNER_ENVIRONMENT:'self-hosted',OPENAI_API_KEY:'private-marker'}});
  const result = run();
  assert.equal(result.status,1);
  const raw = readFileSync(output,'utf8');
  assert(![raw,result.stdout,result.stderr].join('').includes('private-marker'));
  const report = JSON.parse(raw);
  const ordinaryWindows = process.platform === 'win32' && userInfo().username !== 'WDAGUtilityAccount';
  assert.equal(report.stage,ordinaryWindows ? 'requires-disposable-windows-sandbox' : 'candidate');
  assert.equal(report.ok,false);
  assert.equal(report.cleanup,true);
  assert.equal(run().status,1);
  assert.equal(readFileSync(output,'utf8'),raw);
});

if (process.env.DESKTOP_BENCH_REPORT) test('six distinct observations survive both lifecycle phases',() => {
  const report = JSON.parse(readFileSync(process.env.DESKTOP_BENCH_REPORT));
  assert(report.ok && report.cleanup && report.identityAndHistoryVerified);
  assert.equal(report.rounds.length,6);
  for (const [index,row] of report.rounds.entries()) {
    assert.equal(row.turn,index + 1);
    assert.equal(row.phase,index < 3 ? 'fresh' : 'reopen');
    assert.equal(row.first,index % 3 === 0);
    for (const key of ['wsMs','persistedMs','completedMs']) assert(row[key] > 0);
  }
  for (const key of ['freshReadyMs','setupMs','freshStopMs','reopenReadyMs','restoreMs','reopenStopMs']) {
    assert(report[key] > 0);
  }
});

test('after failed stop and host death, retry the packaged reaper before deleting state',{
  skip:process.platform !== 'darwin'
},async t => {
  const {desktop} = await import('./windows/desktop.mjs');
  const dir = mkdtempSync(join(tmpdir(),'reap-test-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const exe = join(dir,'host');
  writeFileSync(exe,`#!/bin/sh
cd "$2" || exit 1
if [ "$3" = --stop ]; then
  echo stop >> attempts
  ! kill -0 "$(cat pid)" 2>/dev/null
  exit $?
fi
echo $$ > pid
mkdir desktop
echo '{"pid":'$$',"solo_startup_error":"fixture"}' > desktop/host-state.json
exec sleep 30
`,{mode:0o700});
  const app = await desktop(dir,exe,true,null,{env:{PATH:'/usr/bin:/bin'}});
  try { await assert.rejects(app.start(),/Solo startup error/); }
  finally { await app.shutdown(true); }
  assert.equal(readFileSync(join(dir,'attempts'),'utf8'),'stop\nstop\n');
});
