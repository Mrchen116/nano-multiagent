import {childProbe, nativeChildren} from './helpers/native-child-probe.js';
import { workDescendants } from './helpers/work-history.js';
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import type { TrajectoryRun } from '@nano/product-contracts';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

const require = createRequire(import.meta.url);

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'nano-run-facts-'));
  const binding = { sessionId: 'root', agentId: 'a', revision: '1', ownerId: 'owner', cwd: home };
  const configuration = { protocol: 1, agents: [{ agentId: 'a', revision: '1', mode: 'global', provider: 'fixture', model: 'test',
    toolAllowlist: ['fixture_legacy_spawn', 'fixture_legacy_send', 'subagent_fork', 'send_message', 'fixture_drain', 'fixture_release'], knowledge: { enabled: false } }], bindings: [binding] };
  let client: RuntimeClient, logs = '';
  const requestsPath = join(home, 'requests.jsonl');
  const failedObservation = join(home, 'failed-observation');
  await writeFile(join(home, 'fixture.mjs'), `import {appendFile,readFile} from 'node:fs/promises';
  import {SessionQueryError} from ${JSON.stringify(require.resolve('@deepseek-ai/dsh-session-query'))};
  export const name='run-facts-fixture';export const inject=['llm','tools','agents','subagents','sessionQuery'];export function apply(ctx){
    // Seed legacy DSH edges via its native tool so the historical navigation contract
    // remains exercised after Global switches new delegations to delegate_worker.
    const mountLegacy=()=>{
      const nativeSpawn=ctx.tools.get('subagent');
      if(nativeSpawn&&!ctx.tools.get('fixture_legacy_spawn'))ctx.tools.register({...nativeSpawn, name:'fixture_legacy_spawn'});
      const nativeSend=ctx.tools.get('send_message');
      if(nativeSend&&!ctx.tools.get('fixture_legacy_send'))ctx.tools.register({...nativeSend, name:'fixture_legacy_send'});
    };
    mountLegacy();ctx.on('tools/change',mountLegacy);
    const observe=ctx.sessionQuery.observeSession.bind(ctx.sessionQuery);
    ctx.sessionQuery.observeSession=async(id,options)=>{
      const failed=await readFile(${JSON.stringify(failedObservation)},'utf8').catch(error=>{if(error.code!=='ENOENT')throw error;});
      if(id===failed)throw new SessionQueryError('controlled child read failure','SESSION_QUERY_PERSISTENCE_FAILED');
      return observe(id,options);
    };
    ctx.tools.register({name:'fixture_drain',description:'Release resident fixture',parameters:{type:'object',properties:{id:{type:'string'}},required:['id']},
      output:{schema:{},render:()=>[{type:'text',text:'released'}]},execute:async(_args,exec)=>{await ctx.subagents.drainDescendants([exec.agent]);return {};}});
    const held=new Map();ctx.tools.register({name:'fixture_release',description:'Release fixture work',parameters:{type:'object',properties:{}},output:{schema:{},render:()=>[{type:'text',text:'released'}]},execute:async()=>{for(const release of held.values())release();held.clear();return {};}});
    const concurrent=new Map();
    const seen=new Set();
    ctx.on('llm/stream',async function*(o){
      await appendFile(${JSON.stringify(requestsPath)},JSON.stringify({sessionId:o.sessionId,messages:o.messages})+'\\n');
      const user=o.messages.findLast(m=>m.role==='user'&&m.source?.kind!=='runtime-context');
      const text=user?.content.find(b=>b.type==='text')?.text??'';
      const key=o.sessionId+':'+user?.id;
      if(['nested','fork-leaf'].includes(text)&&!seen.has(key))await new Promise(resolve=>{concurrent.set(text,resolve);if(concurrent.size===2)for(const ready of concurrent.values())ready();});
      if(text==='child-fail')throw new Error('controlled child failure');
      if(text==='child-cancel'){ctx.agents.get(o.sessionId).cancel({kind:'hook',reason:'controlled cancellation'});}
      if(text==='resident'){await new Promise(resolve=>held.set(o.sessionId,resolve));}
      if(text==='child-hold'||text==='child-nested-hold'&&seen.has(key)){await new Promise((resolve,reject)=>{o.signal.addEventListener('abort',()=>reject(o.signal.reason),{once:true});});}
      const call=(id,name,args)=>({type:'block-end',index:id==='fork-call'?1:0,block:{type:'tool-call',id,name:name==='subagent'&&o.sessionId==='root'?'fixture_legacy_spawn':name,arguments:JSON.stringify(args)}});
      let calls=[];
      if(!seen.has(key)){
        seen.add(key);
        if((user?.source?.channel==='runtime-recovery'||String(user?.source?.rpcId??'').startsWith('nano-runtime-recovery:'))&&o.sessionId!=='root'){const parentId=ctx.agents.get(o.sessionId).session.header.parentSession;calls=[call('return-'+user.id,'send_message',{agent:parentId==='root'?'lead':parentId,message:'resumed-result '+o.sessionId})];}
        if(text==='parallel')calls=[call('spawn-call','subagent',{prompt:'nested',description:'Ordinary work'}),call('fork-call','subagent_fork',{prompt:'fork-leaf',description:'Fork work'})];
        if(text==='nested')calls=[call('nested-call','subagent',{prompt:'leaf',description:'Nested work'})];
        if(text==='leaf')calls=[call('too-deep','subagent',{prompt:'unreachable',description:'Third level'})];
        if(text==='background')calls=[call('background-call','subagent',{prompt:'resident',description:'Resident work'})];
        if(text.startsWith('wake:'))calls=[call(user.id+'-wake','fixture_legacy_send',{agent:text.slice(5),message:'resident-again'})];
        if(text==='release')calls=[call(user.id+'-release','fixture_release',{})];
        if(text.startsWith('drain:'))calls=[call(user.id+'-drain','fixture_drain',{id:text.slice(6)})];
        if(['fail','cancel'].includes(text))calls=[call(text+'-call','subagent_fork',{prompt:'child-'+text,description:text})];
        if(text==='fork-tree-crash')calls=[call(user.id+'-fork-tree','subagent_fork',{prompt:'child-nested-hold',description:'Interrupted fork tree'}),call('fork-call','subagent',{prompt:'child-hold',description:'Resumable sibling'})];
        if(text==='fork-crash')calls=[call(user.id+'-fork','subagent_fork',{prompt:'child-hold',description:'Interrupted fork'})];
        if(text==='nested-crash')calls=[call(user.id+'-nested','delegate_worker',{action:'start',message:'child-nested-hold',label:'Nested interrupted work'})];
        if(text==='child-nested-hold')calls=[call(user.id+'-grandchild','subagent',{prompt:'child-hold',description:'Nested interrupted leaf'})];
        if(text==='crash')calls=[call(user.id+'-crash','subagent',{prompt:'child-hold',description:text})];
      }
      if(calls.length){for(const item of calls)yield item;yield{type:'finish',reason:{kind:'tool-calls'}};return;}
      yield{type:'block-end',index:0,block:{type:'text',text:'done'}};yield{type:'finish',reason:{kind:'stop'}};
    });
  }`);
  await prepareProfile(home, [
    { id: 'session-persistence-jsonl', config: { root: join(home, 'sessions'), compression: 'none' } },
    { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test' }], retryPolicy: { mode: 'normal', maxRetries: 0 } } } } },
    { insert: [childProbe, { id: 'run-facts-fixture', name: join(home, 'fixture.mjs') }] },
  ]);
  const start = async (ensure = true) => {
    client = new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' }, onLog: text => { logs += text; } });
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', configuration);
    if (ensure) await client.rpc.request('session.ensure', binding);
  };
  const prepare = (sessionId = 'root') => client.rpc.request('trajectory.prepare', { observerId: sessionId, rootAgentId: 'a', rootSessionId: 'root', sessionId, ownerId: 'owner', nodeId: 'node', nodeEpoch: 1 });
  const runs = async (sessionId = 'root') => (await client.rpc.request('trajectory.call', { observerId: sessionId, method: 'trajectory/runs' }) as { value: TrajectoryRun[] }).value;
  let counter = 0;
  const submit = async (text: string, channel = 'test') => {
    const inputId = `input-${++counter}`;
    const heartbeat = channel === 'heartbeat';
    expect(await client.rpc.request('session.submit', { sessionId: 'root', inputId, mode: 'followup', onlyIfIdle: heartbeat,
      content: [{ type: 'text', text }], source: { kind: heartbeat ? 'system' : 'human', actorId: 'owner', channel, messageId: inputId },
    })).toMatchObject({accepted: true});
    await expect.poll(async () => (await client.rpc.request('session.lookup', { sessionId: 'root', inputId }) as any).terminal, { timeout: 10000 }).toBeTruthy();
  };
  const events = async (sessionId: string) => sessionId === 'root' ? (await client.rpc.request('session.observe', { sessionId }) as { events: any[] }).events : (await workDescendants(client.rpc, { sessionId: 'root' }) as { id: string; events: any[] }[]).find(child => child.id === sessionId)!.events;
  const requests = async () => (await readFile(requestsPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const notices = async () => {
    const body = await readFile(join(home, 'storages/nano_subagent_recovery/sessions/root.json'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    return body && JSON.parse(body).record;
  };
  const ensure = () => client.rpc.request('session.ensure', binding);
  await start(); await prepare();
  return { home, start, ensure, prepare, runs, submit, events, requests, notices, nativeChildren: () => nativeChildren(home),
    failChildObservation: (id: string) => writeFile(failedObservation, id),
    restoreChildObservation: () => unlink(failedObservation),
    logs: () => logs, client: () => client,
    close: async () => { if (client.process.exitCode === null) { client.process.kill('SIGKILL'); await client.exited; } await rm(home, { recursive: true, force: true }); } };
}

it('records exact ordinary/fork bounds and parallel/nested causal links, then reads them cold after restart', async () => {
  const f = await fixture();
  try {
    await f.submit('seed completed parent history');
    await f.submit('parallel');
    await expect.poll(async () => {
      const current = await f.runs();
      return current.length === 2 && current.every(run => run.state === 'completed');
    }, { timeout: 15000 }).toBe(true);
    await expect.poll(async () => {
      const spawn = (await f.runs()).find(run => run.provider === 'spawn');
      if (!spawn) return false;
      await f.prepare(spawn.sessionId);
      const childRuns = await f.runs(spawn.sessionId);
      return childRuns.length === 2 && childRuns.every(run => run.state === 'completed');
    }, { timeout: 15000 }).toBe(true);
    await expect.poll(async () => ((await f.client().rpc.request('session.observe', { sessionId: 'root' })) as any).status, { timeout: 15000 }).toBe('idle');
    const runs = await f.runs();
    expect(runs, f.logs()).toHaveLength(2);
    const descendants = await workDescendants(f.client().rpc, {sessionId:'root'});
    for (const run of runs) {
      expect(descendants.find(row => row.id === run.sessionId)?.toolLaunches).toEqual([
        {runId:run.runId, callId:run.callId, turn:expect.any(Number)},
      ]);
    }
    const rootEvents = await f.events('root');
    for (const run of runs) {
      expect(run).toMatchObject({ parentSessionId: 'root', kind: 'tool', delegation: 'background', state: 'completed', stopReason: 'completed' });
      expect(run.launchSeq).toBe(rootEvents.find(e => e.type === 'tool/call' && e.data.callId === run.callId).seq);
      const events = await f.events(run.sessionId);
      expect(run.startSeq).toBeDefined();
      expect(events.find(e => e.type === 'subagent/descriptor').seq).toBeGreaterThanOrEqual(run.startSeq!);
      expect(events.find(e => e.type === 'user/message').seq).toBeGreaterThanOrEqual(run.startSeq!);
      expect(run.endSeq).toBe(events.at(-1).seq);
      expect(events.filter(e => e.seq >= run.startSeq!).some(e => e.type === 'user/message')).toBe(true);
    }
    const fork = runs.find(run => run.provider === 'fork')!;
    const spawn = runs.find(run => run.provider === 'spawn')!;
    expect(fork.startSeq).toBeGreaterThan(spawn.startSeq!);
    expect(fork.startSeq).toBeGreaterThan(rootEvents.find(e => e.type === 'turn/end').seq);
    expect(fork.startedAt).toBeLessThanOrEqual(spawn.endedAt!);
    expect(spawn.startedAt).toBeLessThanOrEqual(fork.endedAt!);
    await f.prepare(spawn.sessionId);
    const childRuns = await f.runs(spawn.sessionId);
    expect(childRuns).toHaveLength(2);
    expect(childRuns).toContainEqual(spawn);
    const nested = childRuns.find(run => run.runId !== spawn.runId)!;
    expect(nested).toMatchObject({ parentSessionId: spawn.sessionId, callId: 'nested-call', state: 'completed' });
    await f.prepare(nested.sessionId);
    expect(await f.runs(nested.sessionId)).toEqual([nested]);
    const depthLimit = (await f.events(nested.sessionId)).find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'too-deep');
    expect(depthLimit.data.message.isError).toBe(true);
    expect(JSON.stringify(depthLimit.data.message)).toMatch(/depth/i);
    await f.client().shutdown(); await f.start(false); await f.prepare();
    expect(await f.runs()).toEqual(runs);
    await f.prepare(spawn.sessionId); expect(await f.runs(spawn.sessionId)).toEqual(childRuns);
  } catch (error) { throw new Error(`${error}\n${f.logs()}`, { cause: error }); }
  finally { await f.close(); }
}, 30000);

it('keeps a continuable residency open across messages and records separate cold-wake epochs', async () => {
  const f = await fixture();
  try {
    await f.submit('background');
    const [first] = await f.runs();
    expect(first).toMatchObject({ kind: 'tool', delegation: 'background', state: 'running', callId: 'background-call' });
    expect(first!.endSeq).toBeUndefined();
    await f.submit(`wake:${first!.sessionId}`);
    expect(await f.runs()).toEqual([first]);
    await f.submit('release');
    await expect.poll(async () => (await f.runs())[0]?.state).toBe('completed');
    const [ended] = await f.runs();
    expect(ended).toMatchObject({ runId: first!.runId, state: 'completed' });
    expect(ended!.endSeq).toBe((await f.events(first!.sessionId)).at(-1).seq);
    await f.submit(`wake:${first!.sessionId}`);
    const repeated = await f.runs();
    expect(repeated).toHaveLength(2);
    const second = repeated.find(run => run.runId !== first!.runId)!;
    expect(second).toMatchObject({ sessionId: first!.sessionId, kind: 'tool', delegation: 'background' });
    expect(second.startSeq).toBeGreaterThan(ended!.endSeq!);
    expect(second.launchSeq).toBeGreaterThan(first!.launchSeq!);
    const descendants = await workDescendants(f.client().rpc, {sessionId:'root'});
    const launches = descendants.find(row => row.id === second.sessionId)?.toolLaunches;
    expect(launches?.map(launch => launch.runId)).toEqual([first!.runId, second.runId]);
    expect(launches![1]!.turn).toBeGreaterThan(launches![0]!.turn);
    await f.submit(`drain:${first!.sessionId}`);
    expect((await f.runs()).every(run => run.state === 'completed')).toBe(true);
  } catch (error) { throw new Error(`${error}\n${f.logs()}`, { cause: error }); }
  finally { await f.close(); }
}, 30000);

it('delivers a lost external worker to its original parent once after cold recovery', async () => {
  const f = await fixture();
  try {
    await f.submit('Establish the original parent');
    await f.client().shutdown();
    const dir = join(f.home, 'storages/nano_local_workers/workers');
    await mkdir(dir, {recursive:true});
    const workerId = 'worker-cold-external';
    await writeFile(join(dir, workerId + '.json'), JSON.stringify({version:1, record:{
      workerId, rootId:'root', callId:'delegate', runtime:'codex', state:'running',
      sessionId:'original-cli-thread', activationId:'activation-a', label:'Audit workspace',
    }}));
    await f.start();
    const reports = async () => (await f.events('root')).filter(event => event.type === 'user/message' &&
      event.data.source?.channel === 'worker-report' && event.data.source.senderSessionId === workerId);
    await expect.poll(async () => (await reports()).length).toBe(1);
    expect((await reports())[0].data.content[0].text).toContain('The execution runtime was interrupted');
    expect((await f.requests()).some(r => r.sessionId === 'root' && r.messages.some((m:any) =>
      m.source?.senderSessionId === workerId && m.content[0].text.includes('Audit workspace')))).toBe(true);
    await f.client().shutdown(); await f.start();
    expect(await reports()).toHaveLength(1);
  } finally {await f.close();}
},30000);

it('resumes both interrupted child levels without new user input while preserving failed and cancelled terminals', async () => {
  const f = await fixture();
  try {
    await f.submit('fail');
    await expect.poll(async () => (await f.runs())[0]?.state, { timeout: 15000 }).toBe('failed');
    await expect.poll(async () => ((await f.client().rpc.request('session.observe', { sessionId: 'root' })) as any).status, { timeout: 15000 }).toBe('idle');
    await f.submit('cancel');
    await expect.poll(async () => (await f.runs())[1]?.state, { timeout: 15000 }).toBe('cancelled');
    await expect.poll(async () => ((await f.client().rpc.request('session.observe', { sessionId: 'root' })) as any).status, { timeout: 15000 }).toBe('idle');
    expect((await f.runs()).map(run => [run.stopReason, run.state])).toEqual([['error', 'failed'], ['aborted', 'cancelled']]);
    await f.submit('nested-crash');
    await expect.poll(async () => (await f.requests()).filter(row => row.messages.some((m:any) => m.content.some((b:any) => b.text === 'child-hold'))).length).toBeGreaterThan(0);
    const work = await f.client().rpc.request('session.work.root', {sessionId:'root'}) as {workerChanges:{workerId:string; label:string}[]};
    const child = work.workerChanges.find(worker => worker.label === 'Nested interrupted work')!.workerId;
    const grandchild = (await f.nativeChildren()).find(entry => entry.parentId === child)!.id;
    const childEvents = async (id: string) => (await f.nativeChildren()).find(entry => entry.id === id)!.events;
    expect((await f.runs()).map(run => run.sessionId)).toContain(child);
    await f.prepare(child);
    expect((await f.runs(child)).map(run => run.sessionId)).not.toContain(grandchild);
    f.client().process.kill('SIGKILL'); await f.client().exited;
    const count = (await f.requests()).length;
    await f.start(false); await f.ensure(); await f.prepare();
    await expect.poll(async () => new Set((await f.requests()).slice(count).map(row=>row.sessionId)).size).toBe(3);
    const resumed = (await f.requests()).slice(count);
    expect(new Set(resumed.map(row=>row.sessionId))).toEqual(new Set(['root',child,grandchild]));
    for (const row of resumed.filter(row=>row.sessionId!=='root')) expect(row.messages.some((m:any)=>(m.source?.channel==='runtime-recovery' || String(m.source?.rpcId ?? '').startsWith('nano-runtime-recovery:')) && m.content[0].text.includes('original authorization'))).toBe(true);
    await expect.poll(async () => (await childEvents(child)).findLast(event=>event.type==='turn/end')?.data.reason.kind).toBe('completed');
    await expect.poll(async () => (await childEvents(grandchild)).findLast(event=>event.type==='turn/end')?.data.reason.kind).toBe('completed');
    expect(resumed.some(row=>row.sessionId==='root'&&JSON.stringify(row.messages).includes('resumed-result'))).toBe(true);
    for(const id of [child,grandchild])expect((await childEvents(id)).some(event=>event.type==='tool/result'&&event.data.message.toolCallId.startsWith('return-')&&!event.data.message.isError)).toBe(true);
    expect((await f.runs()).slice(0,2).map(run=>run.state)).toEqual(['failed','cancelled']);
    // A child's turn/end precedes delivery and consumption of its settlement by the root.
    await expect.poll(async () => (await f.events('root')).some(event => event.type === 'user/message' &&
      event.data.source?.kind === 'subagent-settled' && event.data.source.senderSessionId === child)).toBe(true);
    await expect.poll(async () => (await f.client().rpc.request('session.observe', {sessionId:'root'}) as any).status).toBe('idle');
    const settled=(await f.requests()).length;
    f.client().process.kill('SIGKILL');await f.client().exited;await f.start();
    expect(await f.requests()).toHaveLength(settled);
  } catch(error) {throw new Error(`${error}\n${f.logs()}`,{cause:error});}
  finally {await f.close();}
},30000);


it('retries a partial crash cut before a managed child can replace interruption evidence', async () => {
  const f = await fixture();
  try {
    await f.submit('crash');
    await f.submit('crash');
    const children = (await f.runs()).map(run => run.sessionId);
    expect(children).toHaveLength(2);
    for (const child of children)
      await expect.poll(async () => (await f.events(child)).some(event => event.type === 'request/header')).toBe(true);
    f.client().process.kill('SIGKILL');
    await f.client().exited;
    const requestsBeforeRestart = (await f.requests()).length;
    await f.failChildObservation(children[1]!);
    await f.start(false);
    const notify = () => f.client().rpc.request('schedule.deleted.notify', {
      agentId: 'a', sessionId: children[0], inputId: 'schedule-deleted:test',
      content: [{type: 'text', text: 'Managed child work'}],
    });
    await expect(notify()).rejects.toThrow('Subagent recovery evidence is temporarily unavailable');
    expect(await f.notices()).toBeUndefined();
    expect(await f.requests()).toHaveLength(requestsBeforeRestart);

    await f.restoreChildObservation();
    expect(await notify()).toMatchObject({durable: true});
    await f.ensure();
    await expect.poll(async () => (await f.requests()).slice(requestsBeforeRestart).some(request=>request.sessionId===children[1] && request.messages.some((m:any)=>m.source?.channel==='runtime-recovery' || String(m.source?.rpcId ?? '').startsWith('nano-runtime-recovery:')))).toBe(true);
    // The first child already received explicit managed work; it is not restarted again.
    expect((await f.requests()).slice(requestsBeforeRestart).filter(request=>request.sessionId===children[0])).toHaveLength(1);
  } catch (error) { throw new Error(`${error}
${f.logs()}`, { cause: error }); }
  finally { await f.close(); }
}, 30000);


async function rewriteAsHistoricalOneShot(home: string, childId: string): Promise<void> {
  const entries = await readdir(join(home, 'sessions'), { recursive: true, withFileTypes: true });
  let matchedCatalog = false;
  let matchedDescriptor = false;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
    const filePath = join(entry.parentPath, entry.name);
    const text = await readFile(filePath, 'utf8');
    const lines = text.split('\n');
    const isTargetChild = lines[0]?.includes(JSON.stringify(childId)) ?? false;
    let changed = false;
    const nextLines = lines.map((line, index) => {
      if (!line.trim() || index === 0) return line;
      const parsed = JSON.parse(line);
      if (parsed.type === 'subagent/catalog' && parsed.data?.childId === childId) {
        changed = true;
        matchedCatalog = true;
        return JSON.stringify({
          ...parsed,
          data: {
            version: 1,
            childId: parsed.data.childId,
            childCreatedAt: parsed.data.childCreatedAt,
            mode: 'one-shot',
            ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
          },
        });
      }
      if (isTargetChild && parsed.type === 'subagent/descriptor') {
        changed = true;
        matchedDescriptor = true;
        return JSON.stringify({
          ...parsed,
          data: {
            version: 3,
            mode: 'one-shot',
            provider: parsed.data.provider,
            ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
          },
        });
      }
      return line;
    });
    if (changed) await writeFile(filePath, nextLines.join('\n'), 'utf8');
  }
  expect({ matchedCatalog, matchedDescriptor }).toEqual({ matchedCatalog: true, matchedDescriptor: true });
  await rm(join(home, 'storages/nano_work_catalog'), { recursive: true, force: true });
}

it.each(['fork-crash','fork-tree-crash'])('returns %s to its original root without blocking resumable siblings',async scenario=>{
 const f=await fixture();
 try{
  await f.client().rpc.request('session.submit',{sessionId:'root',inputId:scenario,mode:'followup',content:[{type:'text',text:scenario}],source:{kind:'human',actorId:'owner',channel:'test',messageId:'fork-crash'}});
  await expect.poll(async()=>(await f.requests()).filter(row=>row.sessionId!=='root').length).toBeGreaterThanOrEqual(scenario==='fork-crash'?1:3);
  const descendants=await workDescendants(f.client().rpc,{sessionId:'root'});
  const forkChild=descendants.find(row=>row.kind==='child'&&row.parentId==='root'&&row.label?.startsWith('Interrupted fork'))!;
  expect(forkChild).toBeDefined();
  f.client().process.kill('SIGKILL');await f.client().exited;const count=(await f.requests()).length;
  await rewriteAsHistoricalOneShot(f.home,forkChild.id);
  await f.start();
  await expect.poll(async()=>((await f.client().rpc.request('session.observe',{sessionId:'root'})) as any).status).toBe('idle');
  const resumed=(await f.requests()).slice(count);
  if(scenario==='fork-crash'){expect(resumed).toHaveLength(1);expect(resumed[0].sessionId).toBe('root');}
  else {const sibling=descendants.find(row=>row.kind==='child'&&row.parentId==='root'&&row.id!==forkChild.id&&row.mode==='continuable')!;await expect.poll(async()=>(await f.requests()).slice(count).some(row=>row.sessionId===sibling.id)).toBe(true);}
  expect(resumed.find(row=>row.sessionId==='root')!.messages.filter((m:any)=>m.source?.channel==='runtime-recovery')).toEqual(expect.arrayContaining([expect.objectContaining({content:expect.arrayContaining([expect.objectContaining({text:expect.stringContaining('could not be resumed in place')})])})]));
  const settled=(await f.requests()).length;f.client().process.kill('SIGKILL');await f.client().exited;await f.start();
  expect(await f.requests()).toHaveLength(settled);
 }finally{await f.close();}
},30000);
