import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { processBirth } from '../src/lifecycle.js';

it.skipIf(process.platform === 'win32').each(['starting', 'locked'])('Desktop quit cancels a %s gateway without stealing the lifecycle lock', async mode => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'desktop-exit-')));
  const config = join(dir, 'config.yaml');
  const marker = join(dir, 'quit');
  const hook = join(dir, 'probe.cjs');
  const active = {managed_by:'crewden-desktop', user_stopped:false};
  const origin = 'http://127.0.0.1:9';
  const env = {...process.env, NANO_INSTALL_ROOT:dir, NANO_TEST_AUTOSTART_DIR:dir,
    CREWDEN_DESKTOP_MANAGED:'1', CREWDEN_DESKTOP_EXIT_FILE:marker, NODE_OPTIONS:'--require=' + JSON.stringify(hook)};
  await writeFile(config, JSON.stringify({node:{node_id:'test',user_id:'owner'}, im_service:{url:origin,token:'fixture'},
    agents:[], llm:{default_model:'m', providers:[{name:'test',base_url:origin,models:[{name:'m'}]}]}}));
  await writeFile(join(dir,'.desktop-active.json'), JSON.stringify(active));
  await writeFile(hook, `
    if (process.argv.includes('--foreground')) {
      require('node:fs').writeFileSync(__dirname+'/pid',String(process.pid));
      if (${mode==='starting'}) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,8000);
      else {
        const tool = require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},20000)'],
          {detached:true,stdio:'ignore'});
        require('node:fs').writeFileSync(__dirname+'/tool',String(tool.pid));
        tool.unref();
      }
    }
  `);
  const cli = resolve('apps/node/lib/cli.js');
  const args = [cli,'local-admin','lifecycle','--config',config,'--owner-id','owner','--origin',origin];
  // Cold DSH startup on shared runners is outside the quit budget.
  const start = spawn(process.execPath,args,{env,timeout:20000});
  const finished = once(start,'exit');
  start.stdin.end(JSON.stringify({action:'start'}));
  let pid = 0;
  let birth: string | undefined;
  try {
    await expect.poll(async()=>pid=Number(await readFile(join(dir,'pid'),'utf8').catch(()=>0)),{timeout:8000}).toBeGreaterThan(0);
    birth = await processBirth(pid);
    if(mode==='locked') {
      await expect.poll(async()=>JSON.parse(await readFile(join(dir,'.gateway-state.json'),'utf8').catch(()=>'{}')).pid,{timeout:8000}).toBe(pid);
      expect((await finished)[0]).toBe(0);
      process.kill(pid, 'SIGSTOP');
      await mkdir(join(dir,'.gateway-lifecycle.lock'));
    }
    await writeFile(marker,'');
    const quit = async () => {
      const stop = spawn(process.execPath,args,{env:{...env,CREWDEN_DESKTOP_EXIT_DEADLINE_MS:String(Date.now()+1600)},timeout:3000});
      stop.stdin.end(JSON.stringify({action:'stop',preserve_user_stopped:true}));
      return (await once(stop,'exit'))[0];
    };
    if(mode==='locked') {
      const file = join(dir,'.gateway-state.json');
      const original = JSON.parse(await readFile(file,'utf8'));
      expect(original.desktop_managed).toBe(true);
      await writeFile(file,JSON.stringify({...original, desktop_managed:false}));
      expect(await quit()).toBe(1);
      expect(await processBirth(pid)).toBe(birth);
      await writeFile(file,JSON.stringify(original));
    }
    expect(await quit()).toBe(0);
    if(mode==='starting') expect((await finished)[0]).not.toBe(0);
    await expect.poll(()=>processBirth(pid),{timeout:1200}).toBeUndefined();
    if(mode==='locked') {
      const tool = Number(await readFile(join(dir,'tool'),'utf8'));
      await expect.poll(()=>processBirth(tool),{timeout:1200}).toBeUndefined();
      await expect(mkdir(join(dir,'.gateway-lifecycle.lock'))).rejects.toMatchObject({code:'EEXIST'});
      expect(JSON.parse(await readFile(join(dir,'.desktop-active.json'),'utf8'))).toMatchObject(active);
    }
  } finally {
    start.kill();
    if(birth && await processBirth(pid) === birth) process.kill(pid,'SIGKILL');
    await rm(dir,{recursive:true,force:true});
  }
},30000);
