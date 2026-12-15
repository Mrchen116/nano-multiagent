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
