import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, expect, it, vi} from 'vitest';
import {LanIdentity, verifyLanIdentity} from '../src/lan-identity.js';
import {reportUpdate} from '../src/node-updater.js';

const service = {url:'http://192.168.1.9:8020', token:'secret', lan_im_id:crypto.randomUUID()};
const matching = () => Response.json({lan_im_id:service.lan_im_id});
afterEach(() => vi.unstubAllGlobals());

it('does not probe unbound origins or issue an authenticated update to a different IM', async () => {
  const fetch = vi.fn(async () => Response.json({lan_im_id:crypto.randomUUID()}));
  vi.stubGlobal('fetch',fetch);
  await verifyLanIdentity({url:service.url,token:'secret'});
  expect(fetch).not.toHaveBeenCalled();
  await expect(reportUpdate({node:{node_id:'test',user_id:'owner'},im_service:service},'test',
    {action:'terminal',state:'interrupted',resumed:true,error_code:'worker_lost'})).rejects.toThrow('LAN IM unavailable');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(new URL('/im/v1/lan/identity',service.url), expect.objectContaining({
    redirect:'error',credentials:'omit',cache:'no-store',
  }));
  expect(JSON.stringify(fetch.mock.calls)).not.toContain('secret');
  expect(JSON.stringify(fetch.mock.calls)).not.toContain(service.lan_im_id);
});

it('checks the protected binding on reconnect, shares only concurrent probes and cancels stale generations',async () => {
  const root = await mkdtemp(join(tmpdir(),'node-lan-'));
  const path = join(root,'config.yaml');
  const fetch = vi.fn(async () => matching());
  vi.stubGlobal('fetch',fetch);
  const lan = new LanIdentity(service,path);
  try {
    await writeFile(path,JSON.stringify({im_service:service}));
    await lan.reconnect();
    const [signal] = await Promise.all([lan.authorize(),lan.authorize()]);
    expect(fetch).toHaveBeenCalledTimes(2);
    const late = Promise.withResolvers<Response>();
    fetch.mockImplementationOnce(() => late.promise);
    const request = lan.authorize();
    lan.disconnect();
    expect(signal.aborted).toBe(true);
    late.resolve(matching());
    await expect(request).rejects.toThrow();
    fetch.mockResolvedValueOnce(Response.json({}, {status:401}));
    await expect(lan.reconnect()).rejects.toThrow('LAN IM unavailable');
    await lan.reconnect();
    await writeFile(path,JSON.stringify({im_service:{...service,url:'http://192.168.1.10'}}));
    await expect(lan.reconnect()).rejects.toThrow('binding changed');
    expect(fetch).toHaveBeenCalledTimes(5);
  } finally { await rm(root,{recursive:true,force:true}); }
});

it('reserves an idle managed node until the host ends the local move, never while busy', async () => {
  const {LocalNodeBridge} = await import('../src/local-bridge.js');
  const {connect} = await import('node:net');
  const {once} = await import('node:events');
  const dir = await mkdtemp(join(tmpdir(),'lan-move-'));
  let busy = true;
  let held = false;
  const released = Promise.withResolvers<void>();
  const bridge = new LocalNodeBridge({
    configPath: join(dir,'config.yaml'), nodeId:'node', ownerId:()=> 'owner',
    nodeEpoch:()=>1, ready:()=>true, connected:()=>false, bindings:()=>[],
    runtime:{request:async()=>({})}, activeTasks:()=>Number(busy),
    holdLanMove:async()=>{
      held=true;
      return ()=>{held=false;released.resolve()};
    },
  });
  try {
    await bridge.start();
    const client = connect(bridge.address);
    const reserve = async () => {
      const response = once(client,'data');
      client.write(JSON.stringify({id:'move',method:'local.lan.hold',ownerId:'owner'})+'\n');
      return JSON.parse((await response)[0].toString());
    };
    expect((await reserve()).ok).toBe(false);
    expect(held).toBe(false);
    busy=false;
    expect((await reserve()).ok).toBe(true);
    expect(held).toBe(true);
    client.destroy();
    await released.promise;
    expect(held).toBe(false);
  } finally {
    await bridge.close();
    await rm(dir,{recursive:true,force:true});
  }
});

it('returns distinct error codes on local.lan.hold (node_busy, node_updating, foreign_owner) and supports legacy private HTTP LAN configs without lan_im_id', async () => {
  const { LocalNodeBridge } = await import('../src/local-bridge.js');
  const { createLocalNodeService } = await import('../src/local-node-service.js');
  const { connect } = await import('node:net');
  const { once } = await import('node:events');
  const dir = await mkdtemp(join(tmpdir(), 'lan-hold-codes-'));
  let activeTasks = 2;
  let updating = false;
  let holdResult: (() => Promise<void>) | undefined = undefined;
  const bridge = new LocalNodeBridge({
    configPath: join(dir, 'config.yaml'),
    nodeId: 'node',
    ownerId: () => 'owner',
    nodeEpoch: () => 1,
    ready: () => true,
    connected: () => false,
    bindings: () => [],
    runtime: { request: async () => ({}) },
    activeTasks: () => activeTasks,
    updateHolding: () => updating,
    holdLanMove: async () => holdResult,
  });
  try {
    await bridge.start();
    const client = connect(bridge.address);
    const send = async (ownerId = 'owner') => {
      const response = once(client, 'data');
      client.write(JSON.stringify({ id: 'move', method: 'local.lan.hold', ownerId }) + '\n');
      return JSON.parse((await response)[0].toString());
    };
    expect(await send('other')).toMatchObject({ ok: false, code: 'foreign_owner' });
    expect(await send('owner')).toMatchObject({ ok: false, code: 'node_busy' });
    activeTasks = 0;
    updating = true;
    expect(await send('owner')).toMatchObject({ ok: false, code: 'node_updating' });
    updating = false;
    holdResult = async () => {};
    expect(await send('owner')).toMatchObject({ ok: true });
    client.destroy();
  } finally {
    await bridge.close();
    await rm(dir, { recursive: true, force: true });
  }

  // Legacy private HTTP LAN config (without lan_im_id) still enters prepareChange with allowUnavailablePartitions: true.
  const legacyDir = await mkdtemp(join(tmpdir(), 'lan-hold-legacy-'));
  const prepareCalls: Array<[string, { allowUnavailablePartitions?: boolean } | undefined]> = [];
  const resumeCalls: string[] = [];
  const svc = createLocalNodeService({
    home: legacyDir,
    configPath: join(legacyDir, 'config.yaml'),
    agents: [],
    configuration: { value: { node: { node_id: 'n', user_id: 'alice' }, im_service: { url: 'http://192.168.10.5:8011' } } },
    connection: { relay: { ready: false }, lan: undefined },
    workers: {},
    hosts: { runtime: { available: false, request: async () => ({}) }, runningSessionsByPartition: new Map() },
    store: { bindings: () => [] },
    inbox: { isDeletedAgent: () => false },
    deletionLedger: { read: () => false },
    activeProductTasks: () => 0,
    updating: () => false,
    reportError: () => {},
    prepareChange: async (op: string, opts?: { allowUnavailablePartitions?: boolean }) => {
      prepareCalls.push([op, opts]);
      return true;
    },
    resumeChange: async (op: string) => {
      resumeCalls.push(op);
    },
    stopping: () => false,
  } as unknown as Parameters<typeof createLocalNodeService>[0]);
  try {
    await svc.start();
    const client = connect(svc.address);
    const response = once(client, 'data');
    client.write(JSON.stringify({ id: 'move', method: 'local.lan.hold', ownerId: 'alice' }) + '\n');
    expect(JSON.parse((await response)[0].toString())).toMatchObject({ ok: true });
    expect(prepareCalls).toHaveLength(1);
    expect(prepareCalls[0]?.[1]).toEqual({ allowUnavailablePartitions: true });
    client.destroy();
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(resumeCalls).toHaveLength(1);
  } finally {
    await svc.close();
    await rm(legacyDir, { recursive: true, force: true });
  }

  // Real createChangeGate + createLocalNodeService wiring: when busy() or runtime rejects update.prepare,
  // holdLanMove awaits resumeChange before returning so LocalNodeBridge reports `node_busy` (not `node_updating`)
  // and `gate.updating()` is already false on reply.
  const { createChangeGate } = await import('../src/change-gate.js');
  const gateDir = await mkdtemp(join(tmpdir(), 'lan-hold-gate-'));
  let busyFlag = true;
  let prepareReady = true;
  const fakeRuntime = {
    available: true,
    request: async (method: string) => {
      await new Promise(resolve => setTimeout(resolve, 15));
      if (method === 'update.prepare') return { ready: prepareReady };
      return { released: true };
    },
  };
  const gate = createChangeGate({
    runtime: fakeRuntime as never,
    busy: () => busyFlag,
    stopping: () => false,
    events: { pauseAll: async () => {}, resumeAll: async () => {} },
    resumeRecovery: () => {},
    admitted: async action => action(),
    recover: async () => {},
  });
  const gateSvc = createLocalNodeService({
    home: gateDir,
    configPath: join(gateDir, 'config.yaml'),
    agents: [],
    configuration: { value: { node: { node_id: 'n', user_id: 'alice' }, im_service: { url: 'http://192.168.10.5:8011' } } },
    connection: { relay: { ready: false }, lan: undefined },
    workers: {},
    hosts: { runtime: fakeRuntime, runningSessionsByPartition: new Map() },
    store: { bindings: () => [] },
    inbox: { isDeletedAgent: () => false },
    deletionLedger: { read: () => false },
    activeProductTasks: () => 0,
    updating: gate.updating,
    reportError: () => {},
    prepareChange: gate.prepareChange,
    resumeChange: gate.resumeChange,
    stopping: () => false,
  } as unknown as Parameters<typeof createLocalNodeService>[0]);
  try {
    await gateSvc.start();
    const client = connect(gateSvc.address);
    const send = async () => {
      const response = once(client, 'data');
      client.write(JSON.stringify({ id: 'move', method: 'local.lan.hold', ownerId: 'alice' }) + '\n');
      return JSON.parse((await response)[0].toString());
    };
    // Case 1: changeBusy() is true (e.g. model setup / config change).
    expect(await send()).toMatchObject({ ok: false, code: 'node_busy' });
    expect(gate.updating()).toBe(false);
    // Case 2: runtime partition returns { ready: false }.
    busyFlag = false;
    prepareReady = false;
    expect(await send()).toMatchObject({ ok: false, code: 'node_busy' });
    expect(gate.updating()).toBe(false);
    // Case 3: once idle, immediate retry succeeds with no lingering stale hold.
    prepareReady = true;
    expect(await send()).toMatchObject({ ok: true });
    expect(gate.updating()).toBe(true);
    client.destroy();
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(gate.updating()).toBe(false);
  } finally {
    await gateSvc.close();
    await rm(gateDir, { recursive: true, force: true });
  }
});
