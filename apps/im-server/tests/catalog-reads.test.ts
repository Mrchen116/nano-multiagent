import Fastify from 'fastify';
import {afterEach, expect, it, vi} from 'vitest';
import {registerControlRoutes} from '../src/control-routes.js';
import {inspectionTimeouts} from '@nano/product-contracts';
import {CatalogReads, catalogReads} from '../src/catalog-reads.js';
import {readNodeCapabilitiesRaw} from '../src/agent-creation.js';
import {fixture, connectFixtureGateway} from './control-fixture.js';

afterEach(() => vi.useRealTimers());
const scope = {owner_id:'owner',node_id:'node',agent_id:'agent',node_epoch:1,workspace_root:'/workspace',profile_version:1,connection:{}};
function deferred<T>() { let resolve!: (value:T)=>void; const promise=new Promise<T>(r=>{resolve=r;}); return {promise,resolve}; }

it('shares refreshes, preserves capture time on hits and refreshes expired data', async()=>{
  vi.useFakeTimers();
  const reads=new CatalogReads(), pending=deferred<any>();
  const load=vi.fn(()=>pending.promise);
  const first=reads.read(scope,load), second=reads.read(scope,load);
  expect(reads.peek(scope)).toBeUndefined();
  pending.resolve({models:[],skills:[],tools:[]});
  const [a,b]=await Promise.all([first,second]); expect(a).toBe(b); expect(load).toHaveBeenCalledTimes(1);
  expect(reads.peek(scope)).toBe(a);
  expect(reads.peek({...scope, connection:{}})).toBeUndefined();
  expect(reads.peek({...scope, node_epoch:2})).toBeUndefined();
  expect(reads.peek({...scope, owner_id:'another-owner'})).toBeUndefined();
  await vi.advanceTimersByTimeAsync(299999);
  expect((await reads.read(scope,load)).captured_at).toBe(a.captured_at);
  await vi.advanceTimersByTimeAsync(1);
  expect(reads.peek(scope)).toBeUndefined();
  expect((await reads.read(scope,load)).captured_at).not.toBe(a.captured_at); expect(load).toHaveBeenCalledTimes(2);
});

it('invalidation rejects old waiters and fences previously delivered results even if a loader ignores abort',async()=>{
  const reads=new CatalogReads(), pending=deferred<any>(); let signal!:AbortSignal;
  const old=reads.read(scope,s=>{signal=s;return pending.promise;});
  const rejected=expect(old).rejects.toMatchObject({statusCode:503});
  reads.invalidateNode('node'); expect(signal.aborted).toBe(true); await rejected;
  const fresh=await reads.read(scope,async()=>({models:[],tools:[],skills:[]}));
  pending.resolve({models:[{name:'obsolete'}],tools:[],skills:[]});
  expect((await reads.read(scope,async()=>{throw new Error('unexpected');})).capabilities).toEqual(fresh.capabilities);
  reads.invalidateNode('node'); expect(fresh.current()).toBe(false);
});

it('bounds hung loaders, applies failure cooldown and recovers after it',async()=>{
  vi.useFakeTimers(); const reads=new CatalogReads();
  const load=vi.fn(()=>new Promise<any>(()=>{}));
  const failed=expect(reads.read(scope,load)).rejects.toMatchObject({statusCode:504});
  await vi.advanceTimersByTimeAsync(inspectionTimeouts(false, false).rpcMs); await failed;
  await expect(reads.read(scope,load)).rejects.toMatchObject({statusCode:504}); expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect((await reads.read(scope,async()=>({models:[],skills:[],tools:[]}))).current()).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('fences identity changes and bounds completed slots without evicting active refreshes',async()=>{
  const reads=new CatalogReads(); const load=async()=>({models:[],skills:[],tools:[]});
  const old=await reads.read(scope,load);
  await reads.read({...scope,connection:{}},load); expect(old.current()).toBe(false);
  const initial=await reads.read(scope,load);
  for(let i=0;i<256;i++)await reads.read({...scope,agent_id:`other-${i}`},load);
  expect(initial.current()).toBe(false);
});

it('rejects excess active scopes and releases every invalidated refresh without waiting for loaders',async()=>{
  const reads=new CatalogReads(),load=()=>new Promise<any>(()=>{});
  const waits=Array.from({length:256},(_,i)=>reads.read({...scope,agent_id:`agent-${i}`},load));
  const done=Promise.allSettled(waits);
  await expect(reads.read({...scope,agent_id:'excess'},load)).rejects.toMatchObject({statusCode:503});
  reads.invalidateNode('node');
  expect((await done).every(result=>result.status==='rejected')).toBe(true);
  expect((await reads.read(scope,async()=>({models:[]}))).current()).toBe(true);
});

it.each(['owner_id','node_id','agent_id','node_epoch','workspace_root','profile_version','connection'] as const)('does not reuse candidates after %s changes',async field=>{
  const reads=new CatalogReads(),load=vi.fn(async()=>({models:[]}));
  await reads.read(scope,load);
  await reads.read({...scope,[field]:field==='connection'?{}:typeof scope[field]==='number'?2:'other'},load);
  expect(load).toHaveBeenCalledTimes(2);
});

it('retains a Windows catalog refresh across a cold worker start',async()=>{
  vi.useFakeTimers(); const reads=new CatalogReads(), pending=deferred<any>();
  const read=reads.read({...scope,connection:{managedWindows:true}},()=>pending.promise);
  await vi.advanceTimersByTimeAsync(12_000);
  pending.resolve({tools:[]});
  expect((await read).current()).toBe(true);
});

it.each([[false,false],[false,true],[true,false],[true,true]])('shares a superseding node catalog within the original deadline (windows=%s, expires=%s)', async (windows,expires) => {
  vi.useFakeTimers();
  const f = fixture();
  connectFixtureGateway(f).managedWindows = windows;
  const old = deferred<any>(), fresh = deferred<any>();
  let freshSignal: AbortSignal | undefined;
  const request = vi.spyOn(f.ctx.gateway, 'request')
    .mockImplementationOnce(() => old.promise)
    .mockImplementationOnce((_node, _command, _input, signal) => {
      freshSignal = signal;
      return fresh.promise;
    });
  const read = () => readNodeCapabilitiesRaw(f.ctx, 'n', 'o1');
  let firstError: unknown;
  const first = read().catch(error => { firstError = error; });
  await vi.advanceTimersByTimeAsync(inspectionTimeouts(windows,true).rpcMs - 10);
  catalogReads(f.ctx).invalidateNode('n');
  await vi.advanceTimersByTimeAsync(0);
  const later = read();
  expect(request).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(expires ? 10 : 9);
  if (expires) expect(firstError).toMatchObject({statusCode:504});
  expect(freshSignal?.aborted).toBe(false);
  fresh.resolve({capabilities:{models:[],skills:[],tools:[]}});
  expect(await later).toMatchObject({tools:[]});
  if (expires) await first;
  else expect(await first).toMatchObject({tools:[]});
});

it('adds only a confirmed catalog to the requesting owner’s opted-in node directory', async () => {
  const f = fixture();
  const connection = connectFixtureGateway(f);
  const app = Fastify();
  registerControlRoutes(app, f.ctx);
  const url = '/im/v1/nodes?include=creation_capabilities';
  const rpc = vi.spyOn(f.ctx.gateway, 'request');
  try {
    expect((await app.inject(url)).json()[0]).not.toHaveProperty('creation_capabilities');
    await catalogReads(f.ctx).read({owner_id:'o1', node_id:'n', node_epoch:1, connection},
      async () => ({models:['provider:model'], tools:[], skills:[]}));
    const live = await app.inject('/im/v1/nodes/n/capabilities');
    expect(live.statusCode).toBe(200);
    const directory = await app.inject(url);
    expect(directory.headers['cache-control']).toBe('private, no-store');
    expect(directory.json()[0].creation_capabilities).toEqual(live.json());
    expect((await app.inject('/im/v1/nodes')).json()[0]).not.toHaveProperty('creation_capabilities');
    expect((await app.inject({url, headers:{'x-user':'u2'}})).json()).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

it('retries GET /im/v1/agents/:agent_id/capabilities once when mid-flight node invalidation supersedes it on the same connection', async () => {
  const f = fixture();
  connectFixtureGateway(f);
  const app = Fastify();
  registerControlRoutes(app, f.ctx);
  const firstPending = deferred<any>();
  let enteredFirst!: () => void;
  const startedFirst = new Promise<void>(resolve => { enteredFirst = resolve; });
  const rpc = vi.spyOn(f.ctx.gateway, 'request')
    .mockImplementationOnce(async () => {
      enteredFirst();
      return firstPending.promise;
    })
    .mockImplementationOnce(async () => ({
      capabilities: { models: [{ name: 'openai:gpt-5.4' }], skills: [], tools: [] },
    }));
  try {
    const responsePromise = app.inject('/im/v1/agents/a/capabilities');
    await startedFirst;
    catalogReads(f.ctx).invalidateNode('n');
    const response = await responsePromise;
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      agent_id: 'a',
      node_id: 'n',
      models: [{ name: 'openai:gpt-5.4' }],
    });
    expect(rpc).toHaveBeenCalledTimes(2);
    firstPending.resolve({ capabilities: { models: [], skills: [], tools: [] } });
  } finally {
    await app.close();
  }
});
