import { expect, it, vi } from 'vitest';
import { createChangeGate } from '../src/change-gate.js';

import type { AgentConfiguration, SessionBinding } from '@nano/product-contracts';
import { InboxStore, KnowledgeUpdates, NodeStore } from '@nano/personal-assistant';
import { RuntimePartitions, type PartitionRuntime, type RuntimePartition } from '../src/runtime-partitions.js';
class Host implements PartitionRuntime {
  available = true;
  calls: {method:string;params:unknown}[] = [];
  listeners = new Set<(method:string,value:unknown)=>void>();
  handlers = new Map<string,(params:unknown)=>unknown>();
  result: Record<string, unknown> = {
    'configuration.apply': {effective:true},
    'model.setup.snapshot': {providers:{},records:{}},
    'session.observe': {status:'idle',events:[],modelRuns:[],modelVersion:'1',approvals:[],throughSeq:-1,durable:true},
    'session.export': {path:'/tmp/export'},
    'session.submit': {accepted:true,pending:true,durable:true},
    'workflow.acknowledge': {acknowledged:true},
    'knowledge.acknowledge': {acknowledged:true},
  };
  async start() {this.available=true;}
  async resumeAfterDependency(needed: () => boolean) { if (!this.available && needed()) await this.start(); }
  async shutdown(){this.available=false;}
  async request(method:string,params:unknown){if(!this.available)throw new Error('offline');this.calls.push({method,params});return this.result[method] ?? {};}
  onNotification(listener:(method:string,value:unknown)=>void){this.listeners.add(listener);return()=>{this.listeners.delete(listener);};}
  handle(method:string,handler:(params:unknown)=>unknown){this.handlers.set(method,handler);}
  emit(method:string,value:unknown){for(const listener of this.listeners)listener(method,value);}
}
const config=(agentId:string,personal=false)=>({agentId,revision:'1',workspace:'/private/work',mode:'global',provider:'p',model:'m',...(personal?{personal:{bindingId:agentId,ownerId:'owner',conversationId:'dm',epoch:1}}:{})}) as AgentConfiguration;
const workflow=(id:string,parentSessionId:string)=>({id,parentSessionId,inputIds:[],meta:{name:'test',description:''},
  startedAt:1,endedAt:2,usage:{},logs:[],result:{value:null,stopReason:'completed'}});
const knowledgeFact=(id:string,agentId:string)=>({id,agentId,rootSessionId:'root-'+agentId,sessionId:'root-'+agentId,
  turn:1,kind:'memory',action:'add',path:'notes.md'});
const submit={inputId:'input',mode:'inject',content:[{type:'text',text:'hello'}],source:{kind:'human',actorId:'owner',channel:'test',messageId:'input'}};
function fixture(cold = false, busy = false){
  const agents=[config('ordinary'),config('pa',true)];
  const bindings=agents.map(agent=>({agentId:agent.agentId,sessionId:`root-${agent.agentId}`,ownerId:'owner',cwd:agent.workspace,revision:'1',conversationId:'dm'})) as SessionBinding[];
  const errors:unknown[]=[];const hosts=new Map<string,Host>();
  const runtime=new RuntimePartitions({agents,configurationBusy:()=>busy,bindings:()=>bindings,create:partition=>{const host=new Host();host.available=!cold;hosts.set(partition.key,host);return host;},onError:error=>errors.push(error)});
  return {runtime,hosts,errors,ordinary:hosts.get('ordinary')!,pa:hosts.get('personal:pa:1')!};
}
it('accepts model catalog refresh hints only from the active ordinary partition', () => {
  const {runtime, ordinary, pa} = fixture();
  const received: string[] = [];
  runtime.onNotification(method => received.push(method));
  const hint = {provider:'deepseek-official'};
  pa.emit('model.setup.catalogChanged',hint);
  expect(received).toEqual([]);
  ordinary.emit('model.setup.catalogChanged',hint);
  expect(received).toEqual(['model.setup.catalogChanged']);
});

it('keeps sessions, child callbacks and configuration in their trusted host',async()=>{
  const {runtime,ordinary,pa,errors}=fixture();const received:unknown[]=[];
  runtime.onNotification((_method,value)=>received.push(value));
  await runtime.request('session.observe',{sessionId:'root-pa'});
  expect(pa.calls.at(-1)?.method).toBe('session.observe');expect(ordinary.calls).toEqual([]);
  await expect(runtime.request('session.observe',{sessionId:'root-pa',agentId:'ordinary'})).rejects.toThrow('conflicting');
  pa.emit('session.event',{sessionId:'child',rootSessionId:'root-pa',event:{type:'step/start'}});
  await runtime.request('session.observe',{sessionId:'child'});expect(pa.calls.at(-1)?.params).toEqual({sessionId:'child'});
  ordinary.emit('session.event',{sessionId:'root-pa',rootSessionId:'root-ordinary'});
  expect(received).toHaveLength(1);expect(errors).toHaveLength(1);
  runtime.handle('product.call',value=>value);
  await expect(Promise.resolve().then(()=>ordinary.handlers.get('product.call')!({agentId:'pa',sessionId:'root-pa'}))).rejects.toThrow('forged');
  await expect(runtime.request('configuration.apply',{...config('pa',true),personal:undefined})).rejects.toThrow('immutable');
});
it('answers only the originating Worker host when a different root reports the same approval ID', async () => {
  const {runtime, ordinary, pa, errors} = fixture();
  pa.result['approval.answer'] = {answered: true};
  const approval = {sessionId:'root-pa', requestId:'call', worker:{workerId:'w1', runtime:'codex', label:'reviewer'}};
  pa.emit('approval.request', approval);
  ordinary.emit('approval.request', {...approval, sessionId:'root-ordinary'});
  ordinary.emit('approval.resolved', {requestId:'call', sessionId:'root-ordinary', outcome:'cancelled'});
  expect(errors.map(String)).toEqual([expect.stringContaining('Conflicting approval'), expect.stringContaining('Conflicting approval')]);
  await runtime.product.request('approval.answer', {requestId:'call', decision:'allowed-once'});
  expect(pa.calls).toEqual([{method:'approval.answer', params:{requestId:'call', decision:'allowed-once'}}]);
  expect(ordinary.calls).toEqual([]);
  runtime.unavailable(runtime.forAgent('pa'));
  await expect(runtime.product.request('approval.answer', {requestId:'call', decision:'allowed-once'})).rejects.toThrow('Unknown approval');
});
it('keeps native collection ACKs scoped even when identifiers collide and another host is offline',async()=>{
  const {runtime,ordinary,pa}=fixture();const partition=runtime.forAgent('pa');
  const port=runtime.scoped(partition);
  ordinary.result['workflow.pending']=[workflow('same','root-ordinary')];
  pa.result['workflow.pending']=[workflow('same','root-pa')];
  ordinary.available=false;
  expect(await port.request('workflow.pending',{})).toEqual([workflow('same','root-pa')]);
  await port.request('workflow.acknowledge',{runId:'same'});
  expect(pa.calls.at(-1)).toEqual({method:'workflow.acknowledge',params:{runId:'same'}});
  expect(ordinary.calls).toEqual([]);
  await expect(runtime.request('workflow.pending',{})).rejects.toThrow('scoped');
  pa.result['knowledge.facts']={facts:[knowledgeFact('forged','ordinary')],reviews:[]};
  await expect(port.request('knowledge.facts',{})).rejects.toThrow('forged');
});
it('routes opaque observer handles only to the prepared generation and releases every prepared update host',async()=>{
  const {runtime,ordinary,pa}=fixture();
  await runtime.request('trajectory.prepare',{observerId:'observer',rootAgentId:'pa',rootSessionId:'root-pa'});
  await runtime.request('trajectory.call',{observerId:'observer',method:'session/read'});
  expect(pa.calls.at(-1)?.method).toBe('trajectory.call');expect(ordinary.calls).toEqual([]);
  expect(runtime.unavailable(runtime.forAgent('pa'))).toEqual(['observer']);
  await expect(runtime.request('trajectory.next',{observerId:'observer'})).rejects.toThrow('generation_changed');
  ordinary.result['update.prepare']={ready:true};pa.result['update.prepare']={ready:false};
  expect(await runtime.request('update.prepare',{operationId:'update'})).toEqual({ready:false});
  expect(ordinary.calls.at(-1)?.method).toBe('update.release');expect(pa.calls.at(-1)?.method).toBe('update.release');
});
it('creates a new personal host before applying its configuration without exposing it to ordinary initialization',async()=>{
  const {runtime,ordinary,hosts}=fixture();await runtime.start();
  await runtime.request('configuration.apply',config('second',true));
  expect(hosts.get('personal:second:1')?.calls.at(-1)?.method).toBe('configuration.apply');
  expect(runtime.forAgent('second').agents.map(agent=>agent.agentId)).toEqual(['second']);
  expect(ordinary.calls).toEqual([]);
});

it('keeps only applied configurations in the restart snapshot',async()=>{
  const {runtime,ordinary,hosts}=fixture();
  const partition=runtime.forAgent('ordinary'),previous=partition.agents[0];
  const candidate={...config('ordinary'),revision:'rejected',features:{cron_scheduling:false}};
  ordinary.result['configuration.prepare']={ready:false,error_code:'capability_in_use'};
  expect(await runtime.request('configuration.prepare',{operationId:'close',fingerprint:'next',config:candidate})).toMatchObject({ready:false});
  expect(partition.agents[0]).toBe(previous);
  ordinary.result['configuration.prepare']={ready:true};
  await runtime.request('configuration.prepare',{operationId:'close',fingerprint:'next',config:candidate});
  expect(partition.agents[0]).toBe(previous);
  ordinary.result['configuration.apply']={effective:false};
  await runtime.request('configuration.apply',candidate);
  expect(partition.agents[0]).toBe(previous);
  ordinary.result['configuration.apply']={effective:true};
  await runtime.request('configuration.apply',candidate);
  expect(partition.agents[0]).toEqual(candidate);
  const fresh=config('new-pa',true);
  await runtime.request('configuration.prepare',{operationId:'new',fingerprint:'new',config:fresh});
  expect(runtime.forAgent('new-pa').agents).toEqual([]);
  await runtime.request('configuration.release',{agentId:'new-pa',operationId:'new'});
  expect(hosts.get('personal:new-pa:1')?.calls.at(-1)?.method).toBe('configuration.release');
});

it('drops unbound preview status without weakening trusted product calls',async()=>{
  const {runtime,pa,errors}=fixture();const received:unknown[]=[];
  runtime.onNotification((_method,value)=>received.push(value));
  pa.emit('session.status',{sessionId:'preview',status:'idle'});
  expect(received).toEqual([]);expect(errors).toEqual([]);
  runtime.handle('product.call',value=>value);
  await expect(Promise.resolve().then(()=>pa.handlers.get('product.call')!({sessionId:'preview'}))).rejects.toThrow('trusted Session lineage');
});

it('does not acknowledge a new host fact when an old generation delivery completes late',async()=>{
  const {runtime,pa,errors}=fixture(),partition=runtime.forAgent('pa');
  const store=new NodeStore(':memory:','owner'),inbox=new InboxStore(':memory:');
  store.bind({agentId:'pa',sessionId:'root-pa',ownerId:'owner',cwd:'/private/work',revision:'1',conversationId:'dm'});
  const fact={...knowledgeFact('same-fact','pa'),reviewId:'same-review'};
  const review={id:'same-review',agentId:'pa',rootSessionId:'root-pa',at:1,kind:'memory',status:'completed'};
  pa.result['knowledge.facts']={facts:[fact],reviews:[review]};
  let release!:()=>void,delivering!:()=>void;
  const started=new Promise<void>(resolve=>{delivering=resolve;}),receipt=new Promise<void>(resolve=>{release=resolve;});
  const updates=new KnowledgeUpdates({nodeId:'node',agents:[config('pa',true)],runtime:runtime.scoped(partition),store,inbox,partitionKey:partition.key,
    im:async()=>({}),onError:error=>errors.push(error),relay:{request:async()=>{delivering();await receipt;return{type:'ack',payload:{message_id:'old-receipt'}};}}});
  try {
    const pending=updates.recover();await started;
    runtime.unavailable(partition);
    pa.result['knowledge.facts']={facts:[{...fact,turn:2}],reviews:[review]};
    release();await pending;
    expect(pa.calls.filter(call=>call.method==='knowledge.acknowledge')).toEqual([]);
    expect(String(errors.at(-1))).toContain('generation_changed');
    await updates.recover();
    expect(pa.calls.filter(call=>call.method==='knowledge.acknowledge')).toEqual([{method:'knowledge.acknowledge',params:{id:'same-fact'}}]);
  } finally {release();await updates.stop();inbox.close();store.close();}
});

it('shares the ordinary host while retaining the personal Agent boundary',async()=>{
  const agents=[config('a'),config('b'),config('pa',true)];
  const runtime=new RuntimePartitions({agents,bindings:()=>[],create:()=>new Host(),onError:()=>{}});
  expect(runtime.forAgent('a')).toBe(runtime.forAgent('b'));
  expect(runtime.forAgent('a')).not.toBe(runtime.forAgent('pa'));
  expect(runtime.forAgent('a').key).toBe('ordinary');
  expect(runtime.partitions.has('control')).toBe(false);
});

it('keeps disabled configuration, previews, model settings and history on the shared host',async()=>{
  const hosts=new Map<string,Host>(),binding={agentId:'a',sessionId:'root-a',ownerId:'owner',cwd:'/private/work',revision:'1'} as SessionBinding;
  const runtime=new RuntimePartitions({agents:[config('a')],bindings:()=>[binding],allowed:()=>false,
    create:p=>{const host=new Host();hosts.set(p.key,host);return host;},onError:()=>{}});
  await runtime.start();
  expect(runtime.available).toBe(true);expect(runtime.availableFor('a')).toBe(false);
  await runtime.request('configuration.prepare',{config:config('a')});
  expect(await runtime.request('configuration.apply',{...config('a'),revision:'2'})).toEqual({effective:true});
  await runtime.request('configuration.preview',{config:config('a')});
  await runtime.request('model.setup.snapshot',{});
  const scope={observerId:'cold',rootAgentId:'a',rootSessionId:'root-a',sessionId:'root-a'};
  await runtime.request('trajectory.prepare',scope);
  await runtime.request('trajectory.call',{observerId:'cold',method:'session/read'});
  await runtime.request('session.export',{sessionId:'root-a'});
  expect(hosts.size).toBe(1);
  expect(hosts.get('ordinary')!.calls.map(call=>call.method)).toEqual(['configuration.prepare','configuration.apply','configuration.preview','model.setup.snapshot','trajectory.prepare','trajectory.call','session.export']);
  await expect(runtime.request('session.submit',{...submit,agentId:'a',sessionId:'root-a'})).rejects.toThrow('agent_disabled');
});

it('fences an in-flight root Work page when its Agent is disabled before reply',async()=>{
  const host=new Host();
  const binding={agentId:'a',sessionId:'root-a',ownerId:'owner',cwd:'/tmp',revision:'1'} as SessionBinding;
  let allowed=true,finish!:(value:unknown)=>void;
  host.result['session.work.root']=new Promise(resolve=>finish=resolve);
  const runtime=new RuntimePartitions({agents:[config('a')],bindings:()=>[binding],allowed:()=>allowed,create:()=>host,onError:()=>{}});
  const page=runtime.request('session.work.root',{sessionId:'root-a'});
  expect(host.calls.at(-1)?.method).toBe('session.work.root');
  allowed=false;
  finish({durable:true,events:[],throughSeq:3});
  await expect(page).rejects.toThrow('agent_disabled');
});

it('fences A callbacks and collections without blocking B in their shared host',async()=>{
  const host=new Host(),errors:unknown[]=[],received:unknown[]=[];
  const bindings=['a','b'].map(agentId=>({agentId,sessionId:'root-'+agentId,ownerId:'owner',cwd:'/tmp',revision:'1'} as SessionBinding));
  const runtime=new RuntimePartitions({agents:[config('a'),config('b')],bindings:()=>bindings,allowed:id=>id!=='a',create:()=>host,onError:error=>errors.push(error)});
  runtime.onNotification((_method,params)=>received.push(params));
  host.emit('session.event',{sessionId:'a-child',rootSessionId:'root-a'});
  host.emit('session.event',{sessionId:'b-child',rootSessionId:'root-b'});
  expect(received).toEqual([{sessionId:'b-child',rootSessionId:'root-b'}]);
  await expect(runtime.request('session.submit',{...submit,sessionId:'a-child'})).rejects.toThrow('agent_disabled');
  await runtime.request('session.submit',{...submit,sessionId:'b-child'});
  await expect(runtime.request('session.submit',{...submit,agentId:'b',sessionId:'root-a'})).rejects.toThrow('conflicting');
  const port=runtime.scoped(runtime.forAgent('a'));
  host.result['knowledge.facts']={facts:bindings.map(binding=>knowledgeFact(binding.agentId,binding.agentId)),reviews:[]};
  expect(await port.request('knowledge.facts',{})).toMatchObject({facts:[{id:'b'}]});
  host.result['workflow.pending']=bindings.map(binding=>workflow(binding.agentId,binding.sessionId));
  expect(await port.request('workflow.pending',{})).toEqual([workflow('b','root-b')]);
  expect(errors).toHaveLength(1);
});

it('does not start ordinary recovery from an initial-ROLE retry that recovery itself must await', async () => {
  const {runtime, ordinary} = fixture();
  await runtime.start();
  ordinary.available = false;
  let starts = 0;
  ordinary.start = async () => { starts++; ordinary.available = true; };
  const intent = {operationId: 'create', fingerprint: 'create-role', config: config('fresh'), initialRole: 'Coordinate releases.'};
  await expect(runtime.request('configuration.prepare', intent)).rejects.toThrow('Runtime recovery pending');
  expect(starts).toBe(0);
  expect(ordinary.calls).toEqual([]);
  // Supervisor recovery makes the host ready before replaying the retained creation intent.
  ordinary.available = true;
  ordinary.result['configuration.prepare'] = {ready: true};
  expect(await runtime.request('configuration.prepare', intent)).toEqual({ready: true});
  expect(ordinary.calls.at(-1)).toEqual({method: 'configuration.prepare', params: intent});
  await runtime.shutdown();
});

it('rejects a malformed fork reply before recording the new session lineage',async()=>{
  const {runtime,pa}=fixture();
  pa.result['session.fork']={sessionId:'untrusted-session',revision:'1'};
  await expect(runtime.product.request('session.fork',{sessionId:'root-pa',messageId:'m',operationId:'fork'})).rejects.toThrow('idMap');
  await expect(runtime.product.request('session.observe',{sessionId:'untrusted-session'})).rejects.toThrow();
  expect(pa.calls.map(call=>call.method)).toEqual(['session.fork']);
});

it('waits for every owned partition to finish stopping before reporting a failure',async()=>{
  const {runtime,ordinary,pa}=fixture();
  const drain=Promise.withResolvers<void>();
  ordinary.shutdown=async()=>{throw new Error('unconfirmed exit');};
  pa.shutdown=async()=>{await drain.promise;};
  let settled=false;
  const stopped=runtime.shutdown().catch(error=>{settled=true;return error;});
  await new Promise<void>(resolve=>setImmediate(resolve));
  expect(settled).toBe(false);drain.resolve();
  await expect(stopped).resolves.toMatchObject({message:'unconfirmed exit'});
});

it('wakes only a still-enabled PA blocked on its model snapshot and stops after the snapshot succeeds', async () => {
  const enabled = new Set(['target', 'other']);
  const hosts = new Map<string, Host>();
  const runtime = new RuntimePartitions({
    agents: [config('target', true), config('other', true)], allowed: id => enabled.has(id),
    bindings: () => [], onError: error => { throw error; },
    create: p => {const host = new Host(); hosts.set(p.key, host); return host;},
  });
  await runtime.start();
  const ordinary = hosts.get('ordinary')!, target = runtime.forAgent('target');
  const targetHost = hosts.get(target.key)!, other = hosts.get(runtime.forAgent('other').key)!;
  ordinary.available = false;
  targetHost.available = false;
  other.available = false; // This sibling failed for an unrelated reason.
  await expect(runtime.personalModelSnapshot(target)).rejects.toThrow('offline');

  ordinary.available = true;
  enabled.delete('target');
  await runtime.resumeModelDependents(() => true);
  expect(target.runtime.available).toBe(false);
  enabled.add('target');
  await runtime.resumeModelDependents(() => false);
  expect(target.runtime.available).toBe(false);
  await runtime.resumeModelDependents(() => true);
  expect(target.runtime.available).toBe(true);
  expect(other.available).toBe(false);

  await runtime.personalModelSnapshot(target);
  targetHost.available = false; // A later unrelated crash retains the normal restart limit.
  await runtime.resumeModelDependents(() => true);
  expect(target.runtime.available).toBe(false);
});

it('routes retired historical DSH trajectory.prepare via real NodeStore.rotateAgentSessions even after switching to cli-main and dormant reclaim', async () => {
  const hosts = new Map<string, Host>();
  const store = new NodeStore(':memory:', 'owner');
  try {
    const initial = store.bind({
      sessionId: 'dsh-old-root',
      agentId: 'eng',
      conversationId: 'global:eng',
      revision: '1',
      ownerId: 'owner',
      cwd: '/tmp',
    });
    const [rotated] = store.rotateAgentSessions('eng', '2', () => 'cli-new-root');
    expect(rotated?.oldBinding.sessionId).toBe(initial.sessionId);
    expect(store.bindings('eng').find(b => b.sessionId === 'dsh-old-root')?.conversationId).toBe('history:dsh-old-root');

    const cliEng: AgentConfiguration = { ...config('eng', false), mainRuntime: 'codex' };
    const runtime = new RuntimePartitions({
      agents: [cliEng],
      bindings: () => store.bindings(),
      lazyOrdinaryDsh: () => true,
      onError: error => { throw error; },
      create: p => { const host = new Host(); host.available = false; hosts.set(p.key, host); return host; },
    });
    await runtime.start();
    expect(runtime.isDormant('ordinary')).toBe(true);
    const ordinary = hosts.get('ordinary')!;
    const cliMain = hosts.get('cli-main')!;
    ordinary.result['trajectory.prepare'] = { version: '0.4.0-rc.2' };
    cliMain.result['trajectory.prepare'] = { version: 'unsupported' };

    // Historical retired DSH session routes to ordinary DSH partition and wakes it lazily from dormant.
    await expect(runtime.request('trajectory.prepare', {
      observerId: 'obs-hist',
      rootAgentId: 'eng',
      rootSessionId: 'dsh-old-root',
      sessionId: 'dsh-old-root',
      ownerId: 'owner',
      nodeId: 'node',
      nodeEpoch: 1,
    })).resolves.toEqual({ version: '0.4.0-rc.2' });
    expect(runtime.isDormant('ordinary')).toBe(false);
    expect(ordinary.calls.map(c => c.method)).toContain('trajectory.prepare');

    // Active CLI session still routes to cli-main (not ordinary).
    await expect(runtime.request('trajectory.prepare', {
      observerId: 'obs-cli',
      rootAgentId: 'eng',
      rootSessionId: 'cli-new-root',
      sessionId: 'cli-new-root',
      ownerId: 'owner',
      nodeId: 'node',
      nodeEpoch: 1,
    })).resolves.toEqual({ version: 'unsupported' });
    expect(cliMain.calls.map(c => c.method)).toContain('trajectory.prepare');
    await runtime.shutdown();
  } finally {
    store.close();
  }
});

it('admits only the held global root continuation during restart', async () => {
  const binding={agentId:'a',sessionId:'root-a',ownerId:'owner',cwd:'/private/work',revision:'1',conversationId:'global:a'};
  const runtime=new RuntimePartitions({agents:[config('a')],bindings:()=>[binding],recovering:()=>true,
    create:()=>new Host(),onError:()=>{}});
  await runtime.start();
  const source={kind:'system',actorId:'a',channel:'runtime-recovery',messageId:'input'};
  const next={...submit,sessionId:'root-a',mode:'followup',source};
  await expect(runtime.request('session.submit',{...next,source:{...source,channel:'inbox'}})).rejects.toThrow('reconnecting');
  await expect(runtime.request('session.submit',{...next,source:{...source,kind:'human'}})).rejects.toThrow('reconnecting');
  await expect(runtime.request('session.submit',next)).resolves.toMatchObject({accepted:true,durable:true});
});

it('reclaims ordinary via suspend() so it can wake cleanly for initialRole and Relay reconnect, and never wakes on cancel', async () => {
  let terminated = false;
  let suspends = 0;
  let starts = 0;
  const host = new Host();
  host.available = false;
  host.start = async () => {
    if (terminated) throw new Error('Agent is disabled');
    starts++;
    host.available = true;
  };
  host.suspend = async () => {
    suspends++;
    host.available = false;
  };
  host.shutdown = async () => {
    terminated = true;
    host.available = false;
  };
  let hasProviders = true;
  const runtime = new RuntimePartitions({
    agents: [config('a')],
    bindings: () => [],
    lazyOrdinaryDsh: () => !hasProviders,
    create: () => host,
    onError: error => { throw error; },
  });
  await runtime.start();
  expect(starts).toBe(1);

  // Removing the last DSH agent reclaims ordinary via suspend(), not terminal shutdown().
  runtime.removeAgent('a');
  expect(await runtime.reclaimDormantOrdinaryIfEmpty()).toBe(true);
  expect(suspends).toBe(1);
  expect(terminated).toBe(false);
  expect(runtime.isDormant('ordinary')).toBe(true);

  // A queued refresh and cancellations must not wake a reclaimed partition.
  expect(await runtime.request('model.setup.catalog', {provider:'deepseek-official'})).toEqual([]);
  expect(await runtime.request('model.setup.cancel', {})).toEqual({});
  expect(await runtime.request('model.setup.cancelVerify', { operationId: 'op-1' })).toEqual({});
  expect(starts).toBe(1);
  expect(runtime.isDormant('ordinary')).toBe(true);

  // configuration.prepare with initialRole must wake dormant ordinary instead of throwing Runtime recovery pending.
  host.result['configuration.prepare'] = { ready: true };
  const intent = { operationId: 'create-2', fingerprint: 'fp-2', config: config('b'), initialRole: 'Coordinate work.' };
  expect(await runtime.request('configuration.prepare', intent)).toEqual({ ready: true });
  expect(starts).toBe(2);
  expect(runtime.isDormant('ordinary')).toBe(false);

  // Reclaim again, then simulate Relay reconnect calling runtime.start() with providers configured.
  expect(await runtime.reclaimDormantOrdinaryIfEmpty()).toBe(true);
  expect(runtime.isDormant('ordinary')).toBe(true);
  await runtime.start();
  expect(starts).toBe(3);
  expect(runtime.isDormant('ordinary')).toBe(false);

  // Terminal shutdown still terminates the host.
  await runtime.shutdown();
  expect(terminated).toBe(true);
});

it('does not mark ordinary dormant when suspend() fails during reclaimDormantOrdinaryIfEmpty()', async () => {
  const errors: unknown[] = [];
  const host = new Host();
  host.available = false;
  host.start = async () => { host.available = true; };
  host.suspend = async () => {
    host.available = false;
    throw new Error('suspend failed');
  };
  const runtime = new RuntimePartitions({
    agents: [config('a')],
    bindings: () => [],
    create: () => host,
    onError: error => { errors.push(error); },
  });
  await runtime.start();
  runtime.removeAgent('a');
  expect(await runtime.reclaimDormantOrdinaryIfEmpty()).toBe(false);
  expect(runtime.isDormant('ordinary')).toBe(false);
  expect(errors).toHaveLength(1);
});

async function changeFixture() {
  const { runtime, ordinary, pa } = fixture();
  await runtime.start();
  ordinary.result['update.prepare'] = pa.result['update.prepare'] = { ready: true };
  const events = { pauseAll: vi.fn(async () => {}), resumeAll: vi.fn(async () => {}) };
  const busy = vi.fn(() => false);
  const stopping = vi.fn(() => false);
  const recover = vi.fn(async () => {});
  const gate = createChangeGate({
    runtime, busy, stopping, events, recover,
    resumeRecovery: vi.fn(),
    admitted: action => action(),
  });
  return { ...gate, ordinary, pa, events, busy, stopping, recover };
}

it.each(['ordinary', 'pa'] as const)('releases the surviving partition when %s exits during a change', async offline => {
  const gate = await changeFixture();
  const survivor = offline === 'pa' ? gate.ordinary : gate.pa;
  expect(await gate.prepareChange('update')).toBe(true);
  expect(gate.events.pauseAll).toHaveBeenCalledOnce();
  await gate[offline].shutdown();
  await gate.resumeChange('update');
  expect(survivor.calls.at(-1)).toEqual({ method: 'update.release', params: { operationId: 'update' } });
  expect(gate[offline].calls.at(-1)?.method).toBe('update.prepare');
  expect(gate.updating()).toBe(false);
  expect(gate.events.resumeAll).toHaveBeenCalledOnce();
  expect(gate.recover).not.toHaveBeenCalled();
  expect(await gate.prepareChange('offline')).toBe(false);
  await gate.resumeChange('offline');

  await gate[offline].start();
  expect(await gate.prepareChange('move')).toBe(true);
  const previousCalls = survivor.calls.length;
  await gate.resumeChange('update');
  expect(survivor.calls).toHaveLength(previousCalls);
  expect(gate.updating()).toBe(true);
  expect(await gate.prepareChange('other')).toBe(false);
  await gate.resumeChange('move');
  for (const host of [gate.ordinary, gate.pa])
    expect(host.calls.at(-1)).toEqual({ method: 'update.release', params: { operationId: 'move' } });
  expect(gate.recover).toHaveBeenCalledOnce();
  expect(gate.events.resumeAll).toHaveBeenCalledTimes(3);
});

it('keeps the busy checks before and after preparation and never resumes sources during shutdown', async () => {
  const gate = await changeFixture();
  gate.busy.mockReturnValueOnce(true);
  expect(await gate.prepareChange('busy')).toBe(false);
  expect(gate.ordinary.calls.some(call => call.method === 'update.prepare')).toBe(false);
  gate.busy.mockReturnValueOnce(false).mockReturnValueOnce(true);
  expect(await gate.prepareChange('busy')).toBe(false);
  expect(gate.events.pauseAll).not.toHaveBeenCalled();
  gate.stopping.mockReturnValue(true);
  await gate.resumeChange('busy');
  expect(gate.ordinary.calls.at(-1)?.method).toBe('update.release');
  expect(gate.events.resumeAll).not.toHaveBeenCalled();
});

it('propagates a live release failure without reporting recovery', async () => {
  const gate = await changeFixture();
  expect(await gate.prepareChange('move')).toBe(true);
  vi.spyOn(gate.ordinary, 'request').mockRejectedValueOnce(new Error('release failed'));
  await expect(gate.resumeChange('move')).rejects.toThrow('release failed');
  expect(gate.pa.calls.at(-1)?.method).toBe('update.release');
  expect(gate.updating()).toBe(false);
  expect(gate.recover).not.toHaveBeenCalled();
  expect(gate.events.resumeAll).not.toHaveBeenCalled();
});

it('does not clear a newer hold when an earlier release finishes after reconnection', async () => {
  const gate = await changeFixture();
  await gate.pa.shutdown();
  const release = Promise.withResolvers<{ released: boolean }>();
  vi.spyOn(gate.ordinary, 'request').mockReturnValueOnce(release.promise);
  const earlier = gate.resumeChange('old');
  await gate.pa.start();
  expect(await gate.prepareChange('new')).toBe(true);
  release.resolve({ released: false });
  await earlier;
  expect(gate.updating()).toBe(true);
  expect(gate.events.resumeAll).not.toHaveBeenCalled();
  await gate.resumeChange('new');
  expect(gate.events.resumeAll).toHaveBeenCalledOnce();
});
it.each([false,true])('keeps provider-configured production hosts lazy through reconnect (CLI=%s)', async hasCli => {
  const {createRuntimeHosts} = await import('../src/runtime-hosts.js');
  const hosts = createRuntimeHosts({
    agents: hasCli ? [{...config('cli'),mainRuntime:'codex'}] : [],
    configuration:{value:{llm:{providers:[{name:'configured'}]}}}, tools:{}, schedule:{}, catalog:{},
    home:'/synthetic', store:{bindings:()=>[]}, operations:{pending:()=>[]}, modelSetup:{busy:false},
    release:{kind:'source'}, reportError:(error:unknown)=>{throw error;}, stopping:()=>false, lifecycle:{ready:async()=>{}},
  } as never);
  const {runtime} = hosts;
  const ordinary = new Host();
  ordinary.available = false;
  let starts = 0;
  ordinary.start = async()=>{starts++;ordinary.available=true;};
  runtime.partitions.get('ordinary')!.runtime = ordinary;
  if (hasCli) runtime.partitions.get('cli-main')!.runtime = new Host();
  await runtime.start();
  await runtime.start();
  expect(runtime.available).toBe(true);
  expect(runtime.isDormant('ordinary')).toBe(true);
  expect(starts).toBe(0);
  await runtime.request('update.release',{});
  expect(ordinary.calls).toEqual([]);
  const wake = ordinary.start;
  ordinary.start = async()=>{throw new Error('optional startup failed');};
  await expect(runtime.request('model.setup.test',{})).rejects.toThrow('optional startup failed');
  expect(runtime.available).toBe(true);
  expect(runtime.isDormant('ordinary')).toBe(true);
  await runtime.start();
  ordinary.start = wake;
  await runtime.request('model.setup.test',{});
  expect(starts).toBe(1);
  hosts.runningSessionsByPartition.get('ordinary')!.add('worker');
  await runtime.start();
  expect(runtime.isDormant('ordinary')).toBe(false);
  expect(await hosts.reclaimDormantOrdinary()).toBe(false);
  hosts.runningSessionsByPartition.get('ordinary')!.clear();
  expect(await hosts.reclaimDormantOrdinary()).toBe(true);
  await runtime.start();
  expect(starts).toBe(1);
  expect(runtime.isDormant('ordinary')).toBe(true);
});

it.each(['relay', 'agent'])('overlaps cold PA launch once with ordinary onReady (%s first)', async first => {
  const {runtime, ordinary, pa} = fixture(true);
  const ready = Promise.withResolvers<void>();
  const target = runtime.forAgent('pa');
  const events: string[] = [];
  ordinary.start = async () => {
    events.push('ordinary');
    await Promise.resolve();
    ordinary.available = true;
    await ready.promise;
    events.push('ready');
  };
  pa.start = async () => {
    events.push('pa');
    await runtime.waitForStartup(target);
    await runtime.personalModelSnapshot(target);
    events.push('snapshot');
    pa.available = true;
  };
  const relay = () => runtime.start(), agent = () => runtime.startAgent('pa');
  const starts = first === 'relay' ? [relay(), agent()] : [agent(), relay()];
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(events).toEqual(['ordinary', 'pa']);
  expect(runtime.availableFor('pa')).toBe(false);
  await expect(runtime.request('configuration.prepare', {config: config('pa', true)})).rejects.toThrow('recovery pending');
  ready.resolve();
  await Promise.all(starts);
  expect(events).toEqual(['ordinary', 'pa', 'ready', 'snapshot']);
  expect(runtime.availableFor('pa')).toBe(true);
});

it('lets ordinary replay pending PA configuration without waiting for its own ready callback', async () => {
  const {runtime, ordinary, pa} = fixture(true, true);
  let launches = 0;
  pa.start = async () => {
    launches++;
    await runtime.waitForStartup(runtime.forAgent('pa'));
    await runtime.personalModelSnapshot(runtime.forAgent('pa'));
    pa.available = true;
  };
  ordinary.start = async () => {
    await Promise.resolve();
    ordinary.available = true;
    await runtime.request('configuration.prepare', {config: config('pa', true)});
  };
  await runtime.start();
  expect(launches).toBe(1);
  expect(pa.calls.map(call => call.method)).toEqual(['configuration.prepare']);
});

it.each(['relay', 'agent'])('keeps targeted PA startup independent of CLI failure (%s first)', async first => {
  const runtime = new RuntimePartitions({
    agents: [config('pa', true), {...config('cli'), mainRuntime: 'codex'}],
    bindings: () => [], onError: error => {throw error;},
    create: () => Object.assign(new Host(), {available: false}),
  });
  const pa = runtime.forAgent('pa');
  let launches = 0;
  pa.runtime.start = async () => {
    launches++;
    await runtime.waitForStartup(pa);
    await runtime.personalModelSnapshot(pa);
    (pa.runtime as Host).available = true;
  };
  runtime.forAgent('cli').runtime.start = async () => {throw new Error('CLI failed');};
  const relay = () => runtime.start(), agent = () => runtime.startAgent('pa');
  const calls = first === 'relay' ? [relay(), agent()] : [agent(), relay()];
  const results = await Promise.allSettled(calls);
  if (first === 'agent') results.reverse();
  expect(results[0]).toMatchObject({status: 'rejected', reason: new Error('CLI failed')});
  expect(results[1].status).toBe('fulfilled');
  expect(runtime.availableFor('pa')).toBe(true);
  expect(launches).toBe(1);
});

it('allows LAN move prepareChange on dormant or partially offline partitions without weakening NodeUpdater or leaking options', async () => {
  // 1. Cold/dormant partitions (e.g. old LAN IP dead at startup): default fails, LAN move succeeds.
  const cold = fixture(true);
  const events = { pauseAll: vi.fn(async () => {}), resumeAll: vi.fn(async () => {}) };
  const busy = vi.fn(() => false);
  const resumeRecovery = vi.fn();
  const coldGate = createChangeGate({
    runtime: cold.runtime,
    busy,
    stopping: () => false,
    events,
    recover: vi.fn(async () => {}),
    resumeRecovery,
    admitted: action => action(),
  });
  expect(await coldGate.prepareChange('regular-update')).toBe(false);
  await coldGate.resumeChange('regular-update');
  expect(await coldGate.prepareChange('lan-move-cold', { allowUnavailablePartitions: true })).toBe(true);
  expect(coldGate.updating()).toBe(true);
  expect(events.pauseAll).toHaveBeenCalledOnce();
  await coldGate.resumeChange('lan-move-cold');
  expect(coldGate.updating()).toBe(false);
  expect(resumeRecovery).toHaveBeenCalledTimes(2);

  // 2. Partially degraded: PA offline, ordinary live -> LAN move forwards pure `{ operationId }` to live host only.
  const gate = await changeFixture();
  await gate.pa.shutdown();
  expect(await gate.prepareChange('regular-degraded')).toBe(false);
  await gate.resumeChange('regular-degraded');
  expect(await gate.prepareChange('lan-move-degraded', { allowUnavailablePartitions: true })).toBe(true);
  expect(gate.ordinary.calls.at(-1)).toEqual({ method: 'update.prepare', params: { operationId: 'lan-move-degraded' } });
  await gate.resumeChange('lan-move-degraded');

  // 3. Live partition busy (`ready: false`) still blocks LAN move.
  gate.ordinary.result['update.prepare'] = { ready: false };
  expect(await gate.prepareChange('lan-move-busy-host', { allowUnavailablePartitions: true })).toBe(false);
  await gate.resumeChange('lan-move-busy-host');
  expect(gate.updating()).toBe(false);
});

it('delivers a returning DSH heartbeat subscription only after a successful engine switch', async () => {
  const {runtime,ordinary,errors}=fixture();
  const agentId='ordinary';
  const home=runtime.forAgent(agentId);
  await runtime.request('configuration.apply',{...config(agentId),mainRuntime:'codex'});
  const seen:string[]=[];
  runtime.onNotification(method=>seen.push(method));
  runtime.scoped(home).onNotification(method=>seen.push('scoped:'+method));
  const apply=ordinary.request.bind(ordinary);
  ordinary.request=async (method,params)=>{
    ordinary.emit('heartbeat.subscription',{agentId,enabled:true});
    expect(runtime.forAgent(agentId).key).toBe('cli-main');
    expect(seen).toEqual([]);
    return apply(method,params);
  };
  ordinary.result['configuration.apply']={effective:false};
  await runtime.request('configuration.apply',config(agentId));
  expect(seen).toEqual([]);
  ordinary.result['configuration.apply']={effective:true};
  await runtime.request('configuration.apply',config(agentId));
  expect(runtime.forAgent(agentId)).toBe(home);
  expect(seen).toEqual(['heartbeat.subscription','scoped:heartbeat.subscription']);
  expect(errors).toEqual([]);
  ordinary.emit('heartbeat.subscription',{agentId:'pa',enabled:true});
  expect(errors).toHaveLength(2);
  expect(seen).toHaveLength(2);
});

it('holds only idle hosts for model edits and sends each host only its own resolved routes',async()=>{
  const {runtime,ordinary,pa} = fixture();
  await runtime.start();
  ordinary.result['update.prepare']={ready:true};
  pa.result['update.prepare']={ready:false};
  await expect(runtime.holdModelRoutes('busy')).rejects.toMatchObject({code:'busy'});
  expect(ordinary.calls.at(-1)).toEqual({method:'update.release',params:{operationId:'models:busy'}});
  pa.result['update.prepare']={ready:true};
  const release=await runtime.holdModelRoutes('commit');
  const routes=['ordinary','pa'].map(agentId=>({agentId,provider:'new',model:'next',revision:'1'}));
  await runtime.request('model.setup.routes',{routes,registeredDshModels:[]});
  expect(ordinary.calls.at(-1)?.params).toEqual({routes:[routes[0]],registeredDshModels:[]});
  expect(pa.calls.at(-1)?.params).toEqual({routes:[routes[1]],registeredDshModels:[]});
  expect(runtime.forAgent('ordinary').agents[0]).toMatchObject(routes[0]!);
  expect(runtime.forAgent('pa').agents[0]).toMatchObject(routes[1]!);
  pa.available = false;
  const old = routes.map(route => ({...route, model:'old'}));
  await expect(runtime.request('model.setup.routes',{routes:old,registeredDshModels:[]})).rejects.toThrow();
  await runtime.request('model.setup.routes',{routes:old,registeredDshModels:[],restoring:true});
  expect(runtime.forAgent('pa').agents[0]).toMatchObject(old[1]!);
  expect(ordinary.calls.at(-1)?.params).toMatchObject({routes:[old[0]]});
  await release();
});
