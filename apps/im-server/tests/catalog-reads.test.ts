import Fastify from 'fastify';
import {afterEach, expect, it, vi} from 'vitest';
import {registerControlRoutes} from '../src/control-routes.js';
import {inspectionTimeouts} from '@nano/product-contracts';
import {
  CATALOG_FAILURE_COOLDOWN_MS,
  CATALOG_FAILURE_MAX_COOLDOWN_MS,
  CatalogReads,
  catalogReads,
} from '../src/catalog-reads.js';
import {readNodeCapabilitiesRaw} from '../src/agent-creation.js';
import {Gateway, type Connection} from '../src/gateway.js';
import {Messaging} from '../src/messaging.js';
import {fixture, connectFixtureGateway} from './control-fixture.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const scope = {owner_id:'owner',node_id:'node',agent_id:'agent',node_epoch:1,workspace_root:'/workspace',profile_version:1,connection:{}};
function deferred<T>() { let resolve!: (value:T)=>void; const promise=new Promise<T>(r=>{resolve=r;}); return {promise,resolve}; }

it('shares refreshes, preserves capture time across transient reconnects and refreshes expired data', async()=>{
  vi.useFakeTimers();
  const reads=new CatalogReads(), pending=deferred<any>();
  const load=vi.fn(()=>pending.promise);
  const first=reads.read(scope,load), second=reads.read(scope,load);
  expect(reads.peek(scope)).toBeUndefined();
  pending.resolve({models:[],skills:[],tools:[]});
  const [a,b]=await Promise.all([first,second]); expect(a).toBe(b); expect(load).toHaveBeenCalledTimes(1);
  expect(reads.peek(scope)).toBe(a);
  expect(reads.peek({...scope, connection:{}})).toBe(a);
  expect(reads.peek({...scope, connection:{managedWindows:true}})).toBeUndefined();
  expect(reads.peek({...scope, node_epoch:2})).toBeUndefined();
  expect(reads.peek({...scope, owner_id:'another-owner'})).toBeUndefined();
  await vi.advanceTimersByTimeAsync(299999);
  expect((await reads.read({...scope, connection:{}},load)).captured_at).toBe(a.captured_at);
  expect(load).toHaveBeenCalledTimes(1);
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

it('bounds hung loaders, applies 2s->4s->8s->10s failure backoff, resets on success, and clears immediately on invalidation',async()=>{
  vi.useFakeTimers(); const reads=new CatalogReads();
  const load=vi.fn(()=>new Promise<any>(()=>{}));
  const rpcMs = inspectionTimeouts(false, false).rpcMs;

  // 1st failure: 2s cooldown (< 3s client auto-retry #1).
  const firstFail=expect(reads.read(scope,load)).rejects.toMatchObject({statusCode:504, code:'catalog_timeout'});
  await vi.advanceTimersByTimeAsync(rpcMs); await firstFail;
  await vi.advanceTimersByTimeAsync(CATALOG_FAILURE_COOLDOWN_MS - 1);
  await expect(reads.read(scope,load)).rejects.toMatchObject({statusCode:504});
  expect(load).toHaveBeenCalledTimes(1);

  // 2nd consecutive failure after 2s: bounded backoff increases to 4s (< 8s client auto-retry #2).
  await vi.advanceTimersByTimeAsync(1);
  const secondFail=expect(reads.read(scope,load)).rejects.toMatchObject({statusCode:504});
  await vi.advanceTimersByTimeAsync(rpcMs); await secondFail;
  expect(load).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(CATALOG_FAILURE_COOLDOWN_MS * 2 - 1);
  await expect(reads.read(scope,load)).rejects.toMatchObject({statusCode:504});
  expect(load).toHaveBeenCalledTimes(2);

  // 3rd consecutive failure after 4s: backoff increases to 8s, then caps at 10s on 4th failure.
  await vi.advanceTimersByTimeAsync(1);
  const thirdFail=expect(reads.read(scope,load)).rejects.toMatchObject({statusCode:504});
  await vi.advanceTimersByTimeAsync(rpcMs); await thirdFail;
  expect(load).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(CATALOG_FAILURE_COOLDOWN_MS * 4 - 1);
  await expect(reads.read(scope,load)).rejects.toMatchObject({statusCode:504});
  expect(load).toHaveBeenCalledTimes(3);

  await vi.advanceTimersByTimeAsync(1);
  const fourthFail=expect(reads.read(scope,load)).rejects.toMatchObject({statusCode:504});
  await vi.advanceTimersByTimeAsync(rpcMs); await fourthFail;
  expect(load).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(CATALOG_FAILURE_MAX_COOLDOWN_MS - 1);
  await expect(reads.read(scope,load)).rejects.toMatchObject({statusCode:504});
  expect(load).toHaveBeenCalledTimes(4);

  // Recovery after 10s resets consecutive failure counter back to 2s.
  await vi.advanceTimersByTimeAsync(1);
  expect((await reads.read(scope,async()=>({models:[],skills:[],tools:[]}))).current()).toBe(true);
  expect(vi.getTimerCount()).toBe(0);

  // Explicit invalidation allows immediate retry without waiting out failure cooldown.
  reads.invalidateNode('node');
  const failingLoad = vi.fn(async () => { throw Object.assign(new Error('Catalog busy'), {statusCode:503, code:'catalog_busy'}); });
  await expect(reads.read(scope, failingLoad)).rejects.toMatchObject({statusCode:503, code:'catalog_busy'});
  await expect(reads.read(scope, failingLoad)).rejects.toMatchObject({statusCode:503});
  expect(failingLoad).toHaveBeenCalledTimes(1);
  reads.invalidateNode('node');
  expect((await reads.read(scope, async () => ({models:[],skills:[],tools:[]}))).current()).toBe(true);
});

it('fences identity changes and bounds completed slots without evicting active refreshes',async()=>{
  const reads=new CatalogReads(); const load=async()=>({models:[],skills:[],tools:[]});
  const old=await reads.read(scope,load);
  await reads.read({...scope,profile_version:2},load); expect(old.current()).toBe(false);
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

it.each(['owner_id','node_id','agent_id','node_epoch','workspace_root','profile_version'] as const)('does not reuse candidates after %s changes',async field=>{
  const reads=new CatalogReads(),load=vi.fn(async()=>({models:[]}));
  await reads.read(scope,load);
  await reads.read({...scope,[field]:typeof scope[field]==='number'?2:'other'},load);
  expect(load).toHaveBeenCalledTimes(2);
});

it('never joins an in-flight RPC or stale failure from a replaced connection, while preserving confirmed catalogs and models across reconnects', async () => {
  const reads = new CatalogReads();
  const conn1 = {owner_id:'owner', node_epoch:1, managedWindows:false};
  const conn2 = {owner_id:'owner', node_epoch:1, managedWindows:false};
  const pending1 = deferred<any>();
  let signal1!: AbortSignal;

  // In-flight RPC on conn1 is aborted when conn2 starts reading.
  const inFlight1 = reads.read({...scope, connection:conn1}, s => { signal1 = s; return pending1.promise; });
  const rejected1 = expect(inFlight1).rejects.toMatchObject({statusCode:503});
  const confirmed = await reads.read({...scope, connection:conn2}, async () => ({models:[{name:'m1'}], skills:[], tools:[]}));
  expect(signal1.aborted).toBe(true);
  await rejected1;

  // Confirmed catalog and live models survive a subsequent transient reconnect to conn3.
  const conn3 = {owner_id:'owner', node_epoch:1, managedWindows:false};
  reads.recordModels('node', conn2, {platform_default_model:'m1', models:[{name:'m1', provider:'p', reasoning:null}]});
  const load = vi.fn(async () => ({models:[], skills:[], tools:[]}));
  expect(await reads.read({...scope, connection:conn3}, load)).toBe(confirmed);
  expect(load).not.toHaveBeenCalled();
  expect(reads.peekModels('node', conn3)).toEqual({platform_default_model:'m1', models:[{name:'m1', provider:'p', reasoning:null}]});
  const modelLoad = vi.fn(async () => ({platform_default_model:'m2', models:[]}));
  expect(await reads.readModels('node', conn3, modelLoad)).toEqual({platform_default_model:'m1', models:[{name:'m1', provider:'p', reasoning:null}]});
  expect(modelLoad).not.toHaveBeenCalled();

  // Different node_epoch never reuses models or catalog cache.
  const connEpoch2 = {owner_id:'owner', node_epoch:2, managedWindows:false};
  expect(reads.peekModels('node', connEpoch2)).toBeUndefined();
  expect(reads.peek({...scope, node_epoch:2, connection:connEpoch2})).toBeUndefined();

  // Prior socket failure cooldown does not block a fresh reconnected socket.
  const failScope1 = {...scope, agent_id:'agent-fail', connection:conn1};
  await expect(reads.read(failScope1, async () => { throw Object.assign(new Error('offline'), {statusCode:503, code:'node_offline'}); }))
    .rejects.toMatchObject({statusCode:503});
  expect((await reads.read({...failScope1, connection:conn2}, async () => ({models:[], skills:[], tools:[]}))).current()).toBe(true);
});

it('observeModelRevision preserves cache across reconnects with the same revision and invalidates on revision or binding changes', async () => {
  const reads = new CatalogReads();
  const conn1 = {node_id:'node', owner_id:'owner', node_epoch:1};
  const conn2 = {node_id:'node', owner_id:'owner', node_epoch:1};
  const conn3 = {node_id:'node', owner_id:'owner', node_epoch:1};

  expect(reads.observeModelRevision(conn1, 'rev-1')).toBe(true);
  const cached = await reads.read({...scope, connection:conn1}, async () => ({models:[{name:'m1'}], skills:[], tools:[]}));
  reads.recordModels('node', conn1, {platform_default_model:'m1', models:[]});

  // Reconnect with same binding + revision preserves both catalog and model caches.
  expect(reads.observeModelRevision(conn2, 'rev-1')).toBe(false);
  expect(reads.peek({...scope, connection:conn2})).toBe(cached);
  expect(reads.peekModels('node', conn2)).toBeDefined();

  // Changed revision immediately invalidates both caches.
  expect(reads.observeModelRevision(conn3, 'rev-2')).toBe(true);
  expect(cached.current()).toBe(false);
  expect(reads.peek({...scope, connection:conn3})).toBeUndefined();
  expect(reads.peekModels('node', conn3)).toBeUndefined();

  // Changed node_epoch invalidates even if revision string is identical.
  const cached2 = await reads.read({...scope, connection:conn3}, async () => ({models:[{name:'m2'}], skills:[], tools:[]}));
  expect(reads.observeModelRevision({node_id:'node', owner_id:'owner', node_epoch:2}, 'rev-2')).toBe(true);
  expect(cached2.current()).toBe(false);
  expect(reads.peek({...scope, connection:conn3})).toBeUndefined();
});

it('emits structured catalog_refresh logs with node_id, agent_id, status_code, and error_code', async () => {
  vi.useFakeTimers();
  const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
  const reads = new CatalogReads();
  const parseLogs = () =>
    infoSpy.mock.calls
      .map(args => {
        try { return JSON.parse(String(args[0])); } catch { return null; }
      })
      .filter(entry => entry?.event === 'catalog_refresh');

  // 1) Node-level success (agent_id: null, status_code: null, error_code: null).
  await reads.read(
    {owner_id:'owner', node_id:'node-a', node_epoch:1, connection:{}},
    async () => ({models:[], skills:[], tools:[]}),
  );
  expect(parseLogs()).toEqual(expect.arrayContaining([
    expect.objectContaining({
      event: 'catalog_refresh',
      node_id: 'node-a',
      agent_id: null,
      result: 'start',
      status_code: null,
      error_code: null,
    }),
    expect.objectContaining({
      event: 'catalog_refresh',
      node_id: 'node-a',
      agent_id: null,
      result: 'success',
      status_code: null,
      error_code: null,
    }),
  ]));

  // 2) Agent-level 504 timeout.
  infoSpy.mockClear();
  const timedOut = expect(reads.read(scope, () => new Promise<any>(() => {}))).rejects.toMatchObject({statusCode:504});
  await vi.advanceTimersByTimeAsync(inspectionTimeouts(false, false).rpcMs);
  await timedOut;
  expect(parseLogs()).toEqual(expect.arrayContaining([
    expect.objectContaining({
      event: 'catalog_refresh',
      node_id: 'node',
      agent_id: 'agent',
      result: 'timeout',
      status_code: 504,
      error_code: 'catalog_timeout',
    }),
    expect.objectContaining({
      event: 'catalog_refresh',
      node_id: 'node',
      agent_id: 'agent',
      result: 'settled',
      status_code: 504,
      error_code: 'catalog_timeout',
    }),
  ]));

  // 3) Agent-level 503 failure with explicit error_code.
  infoSpy.mockClear();
  reads.invalidateNode('node');
  await expect(
    reads.read(scope, async () => {
      throw Object.assign(new Error('Inspection busy'), {statusCode:503, code:'catalog_busy'});
    }),
  ).rejects.toMatchObject({statusCode:503, code:'catalog_busy'});
  expect(parseLogs()).toEqual(expect.arrayContaining([
    expect.objectContaining({
      event: 'catalog_refresh',
      node_id: 'node',
      agent_id: 'agent',
      result: 'failed',
      status_code: 503,
      error_code: 'catalog_busy',
    }),
  ]));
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

it('suppresses unconditional catalog_refresh storms and preserves warm cache on established-node WS reconnects, while still invalidating on revision or config drift', async () => {
  const f = fixture();
  const {ctx, db} = f;
  db.prepare("INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('o1','owner-binding','Owner','o1',datetime('now'),'active')").run();
  db.prepare("INSERT OR IGNORE INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('n','o1',1)").run();
  ctx.messaging = new Messaging(ctx);
  const gateway = new Gateway(ctx);
  ctx.gateway = gateway;

  const calls: string[] = [];
  let modelName = 'openai:gpt-5.4';
  gateway.request = (async (_node: string, method: string) => {
    calls.push(method);
    return {capabilities: {models: [{name: modelName}], skills: [], tools: []}};
  }) as typeof gateway.request;

  const app = Fastify();
  registerControlRoutes(app, ctx);
  await app.ready();

  const makeConnection = () => ({
    node_id: 'n',
    owner_id: 'o1',
    node_epoch: 1,
    token: 'tok',
    lastSeen: Date.now(),
    socket: {readyState: 1, close: () => {}, send: () => {}} as any,
  }) as Connection;

  const flushImmediate = () => new Promise<void>(resolve => setImmediate(resolve));

  try {
    // 1) Initial register of established node with existing agent 'a' does NOT fire background node.capabilities.resolve.
    const conn1 = makeConnection();
    await (gateway as any).handleFrame(conn1, 'node.register', {
      node_id: 'n',
      agents: ['a'],
      model_revision: 'rev-1',
      boot_id: 'boot-1',
      capabilities_revision: 0,
      version: '1.0.0',
      capabilities: {model_setup: true},
    });
    await flushImmediate();
    expect(calls).toEqual([]);

    // 2) On-demand settings + node capabilities reads populate cache.
    expect((await app.inject('/im/v1/agents/a/settings')).statusCode).toBe(200);
    expect((await app.inject('/im/v1/nodes/n/capabilities')).statusCode).toBe(200);
    expect(calls).toEqual(['agent.capabilities.resolve', 'node.capabilities.resolve']);

    // 3) Transient WS reconnect with same boot_id, capabilities_revision, and model_revision keeps warm cache.
    const conn2 = makeConnection();
    await (gateway as any).handleFrame(conn2, 'node.register', {
      node_id: 'n',
      agents: ['a'],
      model_revision: 'rev-1',
      boot_id: 'boot-1',
      capabilities_revision: 0,
      version: '1.0.0',
      capabilities: {model_setup: true},
    });
    await flushImmediate();
    expect(calls).toEqual(['agent.capabilities.resolve', 'node.capabilities.resolve']);
    expect((await app.inject('/im/v1/agents/a/settings')).statusCode).toBe(200);
    expect((await app.inject('/im/v1/nodes/n/capabilities')).statusCode).toBe(200);
    expect(calls).toEqual(['agent.capabilities.resolve', 'node.capabilities.resolve']);

    // 4) Reconnect with a new model_revision invalidates immediately without unsolicited background storm.
    modelName = 'openai:gpt-5.5';
    const conn3 = makeConnection();
    await (gateway as any).handleFrame(conn3, 'node.register', {
      node_id: 'n',
      agents: ['a'],
      model_revision: 'rev-2',
      boot_id: 'boot-1',
      capabilities_revision: 1,
      version: '1.0.0',
      capabilities: {model_setup: true},
    });
    await flushImmediate();
    expect(calls).toEqual(['agent.capabilities.resolve', 'node.capabilities.resolve']);
    const afterRevision = await app.inject('/im/v1/agents/a/settings');
    expect(afterRevision.statusCode).toBe(200);
    expect(afterRevision.json().live_capabilities.models).toMatchObject([{name: 'openai:gpt-5.5'}]);
    expect(calls).toEqual(['agent.capabilities.resolve', 'node.capabilities.resolve', 'agent.capabilities.resolve']);

    // 5) Reconnect with local agent config drift bumps profile_version -> misses cache even with same revisions.
    const conn4 = makeConnection();
    await (gateway as any).handleFrame(conn4, 'node.register', {
      node_id: 'n',
      agents: ['a'],
      model_revision: 'rev-2',
      boot_id: 'boot-1',
      capabilities_revision: 1,
      version: '1.0.0',
      capabilities: {model_setup: true},
      agent_configurations: {
        a: {display_name: 'Locally Renamed Agent'},
      },
    });
    await flushImmediate();
    expect((await app.inject('/im/v1/agents/a/settings')).statusCode).toBe(200);
    expect(calls).toEqual([
      'agent.capabilities.resolve',
      'node.capabilities.resolve',
      'agent.capabilities.resolve',
      'agent.capabilities.resolve',
    ]);
  } finally {
    await app.close();
  }
});

it('preserves initial onboarding prewarm for agentless nodes, skips redundant reconnect warmups, and re-warms on revision change', async () => {
  const f = fixture();
  const {ctx, db} = f;
  db.prepare("DELETE FROM agent_profiles WHERE node_id='n'").run();
  db.prepare("INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('o1','owner-binding','Owner','o1',datetime('now'),'active')").run();
  db.prepare("INSERT OR IGNORE INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('n','o1',1)").run();
  ctx.messaging = new Messaging(ctx);
  const gateway = new Gateway(ctx);
  ctx.gateway = gateway;

  let resolveCalls = 0;
  gateway.request = (async (_node: string, method: string) => {
    if (method === 'node.capabilities.resolve') {
      resolveCalls++;
      return {capabilities: {models: [{name: `rev-model-${resolveCalls}`}], skills: [], tools: []}};
    }
    return {};
  }) as typeof gateway.request;

  const makeConnection = () => ({
    node_id: 'n',
    owner_id: 'o1',
    node_epoch: 1,
    token: 'tok',
    lastSeen: Date.now(),
    socket: {readyState: 1, close: () => {}, send: () => {}} as any,
  }) as Connection;

  const flush = async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
    await new Promise<void>(resolve => setImmediate(resolve));
  };

  // 1) Initial bootstrap on agentless node prewarms creation catalog.
  await (gateway as any).handleFrame(makeConnection(), 'node.register', {
    node_id: 'n',
    agents: [],
    model_revision: 'rev-1',
    boot_id: 'boot-1',
    capabilities_revision: 0,
    version: '1.0.0',
    capabilities: {model_setup: true},
  });
  await flush();
  expect(resolveCalls).toBe(1);

  // 2) Transient reconnect with same boot_id, capabilities_revision, and model_revision keeps warm cache.
  await (gateway as any).handleFrame(makeConnection(), 'node.register', {
    node_id: 'n',
    agents: [],
    model_revision: 'rev-1',
    boot_id: 'boot-1',
    capabilities_revision: 0,
    version: '1.0.0',
    capabilities: {model_setup: true},
  });
  await flush();
  expect(resolveCalls).toBe(1);

  // 3) Reconnect with a new model_revision invalidates and re-prewarms.
  await (gateway as any).handleFrame(makeConnection(), 'node.register', {
    node_id: 'n',
    agents: [],
    model_revision: 'rev-2',
    boot_id: 'boot-1',
    capabilities_revision: 1,
    version: '1.0.0',
    capabilities: {model_setup: true},
  });
  await flush();
  expect(resolveCalls).toBe(2);
});
