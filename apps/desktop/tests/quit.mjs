// node apps/desktop/tests/quit.mjs apps/desktop/target/debug/crewden-desktop
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = await mkdtemp(join(tmpdir(), 'crewden-quit-'));
const desktop = join(root, 'desktop');
const cli = join(root, 'apps/node/lib');
await mkdir(cli, { recursive: true });
await writeFile(join(cli,'cli.js'), `
  const fs = require('node:fs');
  const origin = process.argv[process.argv.indexOf('--origin')+1];
  const home = process.env.CREWDEN_DESKTOP_HOME;
  if (!fs.existsSync(process.env.CREWDEN_DESKTOP_EXIT_FILE)) process.exit(2);
  fs.appendFileSync(home+'/trace', JSON.stringify({origin,pid:process.pid,at:Date.now(),
    deadline:Number(process.env.CREWDEN_DESKTOP_EXIT_DEADLINE_MS)})+'\\n');
  if (origin.includes('slow')) setTimeout(()=>{},30000);
  else setTimeout(()=>console.log(JSON.stringify({ok:true,status:200,
    data:{ok:true,autostart:true,running:false,active_tasks:0}})),1500);
`);
for (const name of ['slow','fast','independent']) {
  const origin = 'https://' + name + '.example.org';
  const dir = join(root,'nano/connections',createHash('sha256').update(origin).digest('hex').slice(0,16));
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'.desktop-active.json'), JSON.stringify({managed_by:name==='independent'?'other':'crewden-desktop'}));
  await writeFile(join(dir,'config.yaml'), 'node:\n  user_id: owner\nim_service:\n  url: '+origin+'\n');
}
const host = spawn(resolve(process.argv[2]), ['--isolated-root',root,'--headless-host','--dev-repo-root',root,
  '--im-origin','http://127.0.0.1:9'], {env:{...process.env,CREWDEN_NODE_BIN:process.execPath},timeout:15000});
const exited = once(host,'exit');
try {
  let state;
  for (let i=0; i<100 && !state; i++) {
    await delay(50);
    state = await readFile(join(desktop,'host-state.json'),'utf8').then(JSON.parse,()=>undefined);
  }
  assert.equal(state?.pid,host.pid);
  const start = performance.now();
  const response = await fetch('http://127.0.0.1:'+state.port+'/desktop/internal/shutdown',
    {method:'POST',headers:{'x-crewden-reload-token':state.reload_token}});
  const ack = performance.now()-start;
  assert.equal(response.status,200);
  assert.equal((await exited)[0],0);
  const elapsed = performance.now()-start;
  const trace = (await readFile(join(desktop,'trace'),'utf8')).trim().split('\n').map(JSON.parse);
  console.log({ack,elapsed,trace}, await readFile(join(desktop,'desktop-host.log'),'utf8'));
  assert.ok(elapsed<10000 && ack<1000);
  assert.equal(trace.length,2);
  assert.ok(Math.abs(trace[0].at-trace[1].at)<1200);
  assert.ok(Math.abs(trace[0].deadline-trace[1].deadline)<100);
  for (const entry of trace) {
    assert.ok(!entry.origin.includes('independent'));
    assert.throws(()=>process.kill(entry.pid,0),{code:'ESRCH'});
  }
} finally {
  host.kill();
  await rm(root,{recursive:true,force:true});
}
